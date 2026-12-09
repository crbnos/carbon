-- A request for a serial or batch part names the unit it goes into: the serial
-- the operator had open, or the job's lot. Delivering it then issues the lot
-- the line feeder scans straight into that unit, as a station scan does.

SET lock_timeout = '5s';

ALTER TABLE "materialRequest"
  ADD COLUMN IF NOT EXISTS "parentTrackedEntityId" TEXT;

ALTER TABLE "materialRequest"
  DROP CONSTRAINT IF EXISTS "materialRequest_parentTrackedEntityId_fkey";

ALTER TABLE "materialRequest"
  -- A unit that is deleted leaves the request to be scanned in at the station.
  ADD CONSTRAINT "materialRequest_parentTrackedEntityId_fkey"
    FOREIGN KEY ("parentTrackedEntityId")
    REFERENCES "trackedEntity"("id") ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS "materialRequest_parentTrackedEntityId_idx"
  ON "materialRequest" ("parentTrackedEntityId")
  WHERE "parentTrackedEntityId" IS NOT NULL;

-- The serials and batches of one item a line feeder may deliver at a
-- location: Available, with stock in a warehouse bin (active, nettable, not
-- lineside), as get_material_request_bins counts them. One row per lot and
-- bin, soonest to expire first.
CREATE OR REPLACE FUNCTION get_material_request_lots(
  p_company_id TEXT,
  p_location_id TEXT,
  p_item_id TEXT
)
RETURNS TABLE (
  "trackedEntityId" TEXT,
  "readableId" TEXT,
  "expirationDate" DATE,
  "storageUnitId" TEXT,
  "storageUnitName" TEXT,
  quantity NUMERIC
)
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  WITH stocked AS (
    SELECT
      il."trackedEntityId",
      il."storageUnitId",
      SUM(il."quantity") AS quantity
    FROM "itemLedger" il
    JOIN "trackedEntity" te
      ON te."id" = il."trackedEntityId"
     AND te."companyId" = il."companyId"
    JOIN "storageUnit" su
      ON su."id" = il."storageUnitId"
     AND su."companyId" = il."companyId"
    WHERE il."companyId" = p_company_id
      AND il."locationId" = p_location_id
      AND il."itemId" = p_item_id
      AND te."status" = 'Available'
      AND su."active"
      AND COALESCE(su."effectiveNettable", true)
    GROUP BY il."trackedEntityId", il."storageUnitId"
    HAVING SUM(il."quantity") > 0
  )
  SELECT
    te."id" AS "trackedEntityId",
    te."readableId",
    te."expirationDate",
    su."id" AS "storageUnitId",
    su."name" AS "storageUnitName",
    LEAST(stocked.quantity, te."quantity") AS quantity
  FROM stocked
  JOIN "trackedEntity" te
    ON te."id" = stocked."trackedEntityId"
   AND te."companyId" = p_company_id
  JOIN "storageUnit" su
    ON su."id" = stocked."storageUnitId"
   AND su."companyId" = p_company_id
  -- Lineside bins feed their station; they are not delivered from.
  WHERE get_effective_work_center_id(stocked."storageUnitId") IS NULL
  ORDER BY te."expirationDate" NULLS LAST, te."readableId", te."id", su."name";
$$;

NOTIFY pgrst, 'reload schema';

RESET lock_timeout;

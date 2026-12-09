-- A material request says how much it asks for and which job material line it
-- replaces. Resolving it issues an untracked part from a bin the line feeder
-- picks, and the request keeps what was delivered: the bin and the quantity.

SET lock_timeout = '5s';

ALTER TABLE "materialRequest"
  ADD COLUMN IF NOT EXISTS "quantity" NUMERIC,
  ADD COLUMN IF NOT EXISTS "jobMaterialId" TEXT,
  ADD COLUMN IF NOT EXISTS "storageUnitId" TEXT,
  ADD COLUMN IF NOT EXISTS "deliveredQuantity" NUMERIC;

ALTER TABLE "materialRequest"
  DROP CONSTRAINT IF EXISTS "materialRequest_quantity_check",
  DROP CONSTRAINT IF EXISTS "materialRequest_deliveredQuantity_check",
  DROP CONSTRAINT IF EXISTS "materialRequest_jobMaterialId_fkey",
  DROP CONSTRAINT IF EXISTS "materialRequest_storageUnitId_fkey";

ALTER TABLE "materialRequest"
  ADD CONSTRAINT "materialRequest_quantity_check"
    CHECK ("quantity" IS NULL OR "quantity" > 0),
  ADD CONSTRAINT "materialRequest_deliveredQuantity_check"
    CHECK ("deliveredQuantity" IS NULL OR "deliveredQuantity" > 0),
  -- Getting a job's method again replaces its materials: the request then
  -- issues as an unplanned part.
  ADD CONSTRAINT "materialRequest_jobMaterialId_fkey" FOREIGN KEY ("jobMaterialId")
    REFERENCES "jobMaterial"("id") ON DELETE SET NULL,
  ADD CONSTRAINT "materialRequest_storageUnitId_fkey" FOREIGN KEY ("storageUnitId")
    REFERENCES "storageUnit"("id") ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS "materialRequest_jobMaterialId_idx"
  ON "materialRequest" ("jobMaterialId") WHERE "jobMaterialId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS "materialRequest_storageUnitId_idx"
  ON "materialRequest" ("storageUnitId") WHERE "storageUnitId" IS NOT NULL;

-- The warehouse bins that hold the items of a location's open requests, with
-- their stock: what the line feeder can deliver from. Station (lineside) and
-- non-nettable bins are left out, as get_picking_list_live_bins leaves them.
-- One read for the whole board.
CREATE OR REPLACE FUNCTION get_material_request_bins(
  p_company_id TEXT,
  p_location_id TEXT
)
RETURNS TABLE (
  "itemId" TEXT,
  "storageUnitId" TEXT,
  "storageUnitName" TEXT,
  quantity NUMERIC
)
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  WITH items AS (
    SELECT DISTINCT "itemId"
    FROM "materialRequest"
    WHERE "companyId" = p_company_id
      AND "locationId" = p_location_id
      AND "status" = 'Open'
      AND "itemId" IS NOT NULL
  )
  SELECT
    il."itemId",
    il."storageUnitId",
    su."name" AS "storageUnitName",
    SUM(il."quantity") AS quantity
  FROM "itemLedger" il
  JOIN items ON items."itemId" = il."itemId"
  JOIN "storageUnit" su
    ON su."id" = il."storageUnitId"
   AND su."companyId" = il."companyId"
  LEFT JOIN "trackedEntity" te
    ON te."id" = il."trackedEntityId"
   AND te."companyId" = il."companyId"
  WHERE il."companyId" = p_company_id
    AND il."locationId" = p_location_id
    AND su."active"
    AND get_effective_work_center_id(il."storageUnitId") IS NULL
    AND storage_unit_is_nettable(il."storageUnitId")
    AND (il."trackedEntityId" IS NULL OR te."status" = 'Available')
  GROUP BY il."itemId", il."storageUnitId", su."name"
  HAVING SUM(il."quantity") > 0
  ORDER BY il."itemId", SUM(il."quantity") DESC, su."name";
$$;

NOTIFY pgrst, 'reload schema';

RESET lock_timeout;

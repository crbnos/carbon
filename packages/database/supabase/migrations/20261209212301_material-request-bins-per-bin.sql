-- The bins holding a location's requested parts: whether a bin is a warehouse
-- bin is decided once per bin, after the ledger is summed, not once per ledger
-- row. Nettable is the joined bin's own column; the lineside walk up the bin's
-- parents runs only for bins that hold stock.

-- Forked from 20261209194833_material-request-bins-bounded.sql; same signature.
CREATE OR REPLACE FUNCTION get_material_request_bins(
  p_company_id TEXT,
  p_location_id TEXT,
  p_item_id TEXT DEFAULT NULL,
  p_bins_per_item INTEGER DEFAULT NULL
)
RETURNS TABLE (
  "itemId" TEXT,
  "storageUnitId" TEXT,
  "storageUnitName" TEXT,
  quantity NUMERIC,
  "binCount" INTEGER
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
      AND (p_item_id IS NULL OR "itemId" = p_item_id)
  ),
  stocked AS (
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
      AND COALESCE(su."effectiveNettable", true)
      AND (il."trackedEntityId" IS NULL OR te."status" = 'Available')
    GROUP BY il."itemId", il."storageUnitId", su."name"
    HAVING SUM(il."quantity") > 0
  ),
  bins AS (
    SELECT stocked.*
    FROM stocked
    -- Lineside bins feed their station; they are not delivered from.
    WHERE get_effective_work_center_id(stocked."storageUnitId") IS NULL
  ),
  ranked AS (
    SELECT
      bins.*,
      -- Fullest first; the id breaks ties so a paged read is stable.
      ROW_NUMBER() OVER (
        PARTITION BY bins."itemId"
        ORDER BY bins.quantity DESC, bins."storageUnitName", bins."storageUnitId"
      ) AS rank,
      COUNT(*) OVER (PARTITION BY bins."itemId")::INTEGER AS "binCount"
    FROM bins
  )
  SELECT
    ranked."itemId",
    ranked."storageUnitId",
    ranked."storageUnitName",
    ranked.quantity,
    ranked."binCount"
  FROM ranked
  WHERE p_bins_per_item IS NULL OR ranked.rank <= p_bins_per_item
  ORDER BY ranked."itemId", ranked.rank;
$$;

-- The board's history reads a location's requests of one status, most
-- recently closed first, then by id: the index holds them in that order, so
-- the first page is read without sorting the whole history.
DROP INDEX IF EXISTS "materialRequest_history_idx";
CREATE INDEX IF NOT EXISTS "materialRequest_history_idx"
  ON "materialRequest" ("companyId", "locationId", "status", "updatedAt" DESC, "id" DESC);

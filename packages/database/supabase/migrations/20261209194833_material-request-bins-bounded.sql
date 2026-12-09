-- The bins holding a location's requested parts, bounded so a large site still
-- answers in one read. The board names a few bins per part and counts the
-- rest (`p_bins_per_item`); a delivery reads every bin of its one part
-- (`p_item_id`), filtered here so the ledger index on the part is used.

-- Forked from 20261209154217_material-request-delivery.sql; the new
-- parameters change the signature, so the old one is dropped.
DROP FUNCTION IF EXISTS get_material_request_bins(TEXT, TEXT);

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
  bins AS (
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

-- Forked from 20261115001836_picking_list_live_bins.sql. Each row now names
-- its stripe, so the MES Issue list ranks a project job's lots by stripe, as
-- the pick-order pool does. A new output column: DROP + CREATE.
DROP FUNCTION IF EXISTS get_issue_tracked_entity_stock(TEXT, TEXT, TEXT[], TEXT[]);

CREATE FUNCTION get_issue_tracked_entity_stock(
  p_company_id TEXT,
  p_location_id TEXT,
  p_item_ids TEXT[],
  p_project_ids TEXT[] DEFAULT ARRAY[NULL]::TEXT[]
)
RETURNS TABLE (
  "trackedEntityId" TEXT,
  "storageUnitName" TEXT,
  "availableQuantity" NUMERIC,
  "projectId" TEXT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  WITH bin_onhand AS (
    SELECT
      il."trackedEntityId",
      il."projectId",
      il."storageUnitId",
      su."name" AS storage_unit_name,
      SUM(il."quantity") AS on_hand
    FROM "itemLedger" il
    LEFT JOIN "storageUnit" su
      ON su."id" = il."storageUnitId"
     AND su."companyId" = il."companyId"
    WHERE il."companyId" = p_company_id
      AND il."locationId" = p_location_id
      AND il."itemId" = ANY(p_item_ids)
      AND il."trackedEntityId" IS NOT NULL
      AND COALESCE(il."projectId", '') = ANY (
        ARRAY(SELECT COALESCE(stripe, '') FROM unnest(COALESCE(p_project_ids, ARRAY[NULL]::TEXT[])) AS stripe)
      )
      AND storage_unit_is_nettable(il."storageUnitId")
    GROUP BY il."trackedEntityId", il."projectId", il."storageUnitId", su."name"
    HAVING SUM(il."quantity") > 0
  ),
  entity_total AS (
    SELECT "trackedEntityId", "projectId", SUM(on_hand) AS total_on_hand
    FROM bin_onhand
    GROUP BY "trackedEntityId", "projectId"
  ),
  primary_bin AS (
    SELECT DISTINCT ON ("trackedEntityId", "projectId")
      "trackedEntityId", "projectId", storage_unit_name
    FROM bin_onhand
    ORDER BY "trackedEntityId", "projectId", on_hand DESC
  )
  SELECT
    et."trackedEntityId",
    pb.storage_unit_name AS "storageUnitName",
    et.total_on_hand AS "availableQuantity",
    et."projectId"
  FROM entity_total et
  JOIN "trackedEntity" te
    ON te."id" = et."trackedEntityId"
   AND te."companyId" = p_company_id
  JOIN primary_bin pb
    ON pb."trackedEntityId" = et."trackedEntityId"
   AND pb."projectId" IS NOT DISTINCT FROM et."projectId"
  WHERE te."status" = 'Available';
$$;

NOTIFY pgrst, 'reload schema';

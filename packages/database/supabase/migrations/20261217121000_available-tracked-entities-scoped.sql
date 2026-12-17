-- Forked from 20261102032700_merge-main-non-nettable-and-project-stripes.sql.
-- Same signature and rows; a tie for a lot's fullest bin now breaks by bin id
-- (the old DISTINCT ON picked one at random). The MES suggestion and the job
-- issue operation read this pool, so three costs go:
--   - `allocated` summed every company's picking allocations; each lot now
--     reads its own, by index, in this company only.
--   - the storage-unit filters ran once per ledger row, consumed history
--     included; they now run once per storage unit that still holds stock
--     (MATERIALIZED keeps the planner from pushing them back onto the rows).
--   - `primary_bin` re-scanned the bins once per lot; one window pass now gives
--     each lot its total and its fullest bin.
CREATE OR REPLACE FUNCTION get_available_tracked_entities(
  p_item_id TEXT,
  p_company_id TEXT,
  p_location_id TEXT,
  p_exclude_lineside BOOLEAN DEFAULT false,
  p_exclude_allocated BOOLEAN DEFAULT false,
  p_exclude_line_id TEXT DEFAULT NULL,
  p_sort_method TEXT DEFAULT 'Default',
  p_project_ids TEXT[] DEFAULT ARRAY[NULL]::TEXT[],
  p_filter_storage_unit BOOLEAN DEFAULT false,
  p_storage_unit_id TEXT DEFAULT NULL,
  p_exclude_non_nettable BOOLEAN DEFAULT false
)
RETURNS TABLE (
  "trackedEntityId" TEXT,
  "readableId" TEXT,
  "storageUnitId" TEXT,
  "storageUnitName" TEXT,
  "availableQuantity" NUMERIC,
  "createdAt" TIMESTAMPTZ,
  "expirationDate" DATE,
  "status" TEXT,
  "projectId" TEXT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
AS $$
  WITH bin_stock AS MATERIALIZED (
    SELECT
      il."trackedEntityId",
      il."projectId",
      il."storageUnitId",
      s."name" AS storage_unit_name,
      SUM(il."quantity") AS on_hand
    FROM "itemLedger" il
    LEFT JOIN "storageUnit" s ON s."id" = il."storageUnitId"
    WHERE il."itemId" = p_item_id
      AND il."companyId" = p_company_id
      AND il."locationId" = p_location_id
      AND il."trackedEntityId" IS NOT NULL
      AND COALESCE(il."projectId", '') = ANY (
        ARRAY(SELECT COALESCE(stripe, '') FROM unnest(COALESCE(p_project_ids, ARRAY[NULL]::TEXT[])) AS stripe)
      )
      AND (
        NOT p_filter_storage_unit
        OR il."storageUnitId" IS NOT DISTINCT FROM p_storage_unit_id
      )
    GROUP BY il."trackedEntityId", il."projectId", il."storageUnitId", s."name"
    HAVING SUM(il."quantity") > 0
  ),
  usable_unit AS MATERIALIZED (
    SELECT unit."storageUnitId"
    FROM (SELECT DISTINCT "storageUnitId" FROM bin_stock) unit
    WHERE (
        NOT p_exclude_lineside
        OR get_effective_work_center_id(unit."storageUnitId") IS NULL
      )
      AND (
        NOT p_exclude_non_nettable
        OR storage_unit_is_nettable(unit."storageUnitId")
      )
  ),
  bin_onhand AS (
    SELECT b.*
    FROM bin_stock b
    WHERE EXISTS (
      SELECT 1 FROM usable_unit u
      -- COALESCE, not IS NOT DISTINCT FROM: the planner can hash it. A NULL bin passes both filters.
      WHERE COALESCE(u."storageUnitId", '') = COALESCE(b."storageUnitId", '')
    )
  ),
  entity_bins AS (
    SELECT
      "trackedEntityId",
      "projectId",
      "storageUnitId",
      storage_unit_name,
      SUM(on_hand) OVER lot AS total_on_hand,
      ROW_NUMBER() OVER (lot ORDER BY on_hand DESC, "storageUnitId") AS bin_rank
    FROM bin_onhand
    WINDOW lot AS (PARTITION BY "trackedEntityId", "projectId")
  )
  SELECT
    eb."trackedEntityId",
    te."readableId",
    eb."storageUnitId",
    eb.storage_unit_name AS "storageUnitName",
    eb.total_on_hand
      - CASE WHEN p_exclude_allocated THEN COALESCE(a.allocated_qty, 0) ELSE 0 END
      AS "availableQuantity",
    te."createdAt",
    te."expirationDate",
    te."status",
    eb."projectId"
  FROM entity_bins eb
  JOIN "trackedEntity" te ON te."id" = eb."trackedEntityId"
  LEFT JOIN LATERAL (
    SELECT SUM(pllte."quantity") AS allocated_qty
    FROM "pickingListLineTrackedEntity" pllte
    JOIN "pickingListLine" pll ON pll."id" = pllte."pickingListLineId"
    JOIN "pickingList" pl ON pl."id" = pll."pickingListId"
    WHERE pllte."trackedEntityId" = eb."trackedEntityId"
      AND pllte."companyId" = p_company_id
      AND pl."status" <> 'Cancelled'
      AND pll."status" <> 'Cancelled'
      AND (p_exclude_line_id IS NULL OR pll."id" <> p_exclude_line_id)
  ) a ON true
  WHERE eb.bin_rank = 1
    AND te."status" = 'Available'
    AND (
      eb.total_on_hand
        - CASE WHEN p_exclude_allocated THEN COALESCE(a.allocated_qty, 0) ELSE 0 END
    ) > 0
  ORDER BY
    CASE WHEN COALESCE(p_sort_method, 'Default') IN ('Default', 'FEFO')
         THEN te."expirationDate" END ASC NULLS LAST,
    CASE WHEN COALESCE(p_sort_method, 'Default') = 'LIFO'
         THEN te."createdAt" END DESC,
    te."createdAt" ASC;
$$;

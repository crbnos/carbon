-- An item type with no page (a Fixture) is no longer searched: the search sync
-- drops it on the item's next event (ITEM_TYPE_LINKS,
-- packages/jobs/src/inngest/functions/events/search-config.ts). Rows indexed
-- before that still link to /x/part/ and open a broken Part page. Remove them
-- from every company's search index now. Each removed row is kept in
-- util."migrationDeletedRow" (tableName is the company's index table).
DO $$
DECLARE
  company RECORD;
  deleted INT;
  total INT := 0;
BEGIN
  FOR company IN
    SELECT r."companyId", 'searchIndex_' || r."companyId" AS "tableName"
    FROM "searchIndexRegistry" r
    WHERE to_regclass(format('public.%I', 'searchIndex_' || r."companyId")) IS NOT NULL
  LOOP
    EXECUTE format($sql$
      WITH removed AS (
        DELETE FROM public.%1$I si
        USING "item" i
        WHERE si."entityType" = 'item'
          AND i."id" = si."entityId"
          AND i."companyId" = %2$L
          AND i."type"::text NOT IN ('Part', 'Service', 'Tool', 'Consumable', 'Material')
        RETURNING si.*
      )
      INSERT INTO util."migrationDeletedRow" ("migration", "tableName", "row")
      SELECT '20261203093355_search-index-pageless-items', %1$L, to_jsonb(removed) - 'searchVector'
      FROM removed
    $sql$, company."tableName", company."companyId");
    GET DIAGNOSTICS deleted = ROW_COUNT;
    total := total + deleted;
  END LOOP;
  RAISE NOTICE 'search-index-pageless-items: % search row(s) deleted and kept in util."migrationDeletedRow"', total;
END $$;

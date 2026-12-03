-- The search index cleanup (migrations/20261203093355_search-index-pageless-items.sql), run
-- twice over a company index holding a Part, a Fixture and a non-item row named by the
-- Fixture's id.
-- Run from the repository root as supabase_admin, as CI does:
-- psql "${SUPABASE_DB_URL/postgres:/supabase_admin:}" -X -v ON_ERROR_STOP=1 -f tests/integration/sql/search-index-pageless-items.test.sql
-- All fixtures are confined to the rolled-back transaction.
\set ON_ERROR_STOP on
BEGIN;
SET LOCAL "app.sync_in_progress" = 'true';
SET LOCAL statement_timeout = '60s';

CREATE TEMP TABLE fixture (key text PRIMARY KEY, value text NOT NULL) ON COMMIT DROP;

DO $fixtures$
DECLARE
  grp text; company text; part text; fixture_item text;
BEGIN
  INSERT INTO "companyGroup" (name, "createdBy") VALUES ('Search cleanup ' || id(), 'system') RETURNING id INTO grp;
  INSERT INTO company (name, "companyGroupId", "baseCurrencyCode", timezone)
    VALUES ('Search cleanup', grp, 'USD', 'America/New_York') RETURNING id INTO company;
  INSERT INTO fixture VALUES ('company', company);
  -- A new company gets its search index from its insert trigger.
  INSERT INTO "unitOfMeasure" (code, name, "companyId", "createdBy")
    VALUES ('EA', 'Each', company, 'system') ON CONFLICT DO NOTHING;
  INSERT INTO item ("readableId", name, type, "replenishmentSystem", "itemTrackingType", "unitOfMeasureCode", "companyId", "createdBy")
    VALUES ('S-PART', 'Searched part', 'Part', 'Buy', 'Inventory', 'EA', company, 'system') RETURNING id INTO part;
  INSERT INTO item ("readableId", name, type, "replenishmentSystem", "itemTrackingType", "unitOfMeasureCode", "companyId", "createdBy")
    VALUES ('S-FIXTURE', 'Searched fixture', 'Fixture', 'Buy', 'Inventory', 'EA', company, 'system') RETURNING id INTO fixture_item;
  EXECUTE format($sql$
    INSERT INTO %I ("entityType", "entityId", title, link) VALUES
      ('item', %L, 'S-PART', '/x/part/' || %L),
      ('item', %L, 'S-FIXTURE', '/x/part/' || %L),
      ('job', %L, 'J-SAME-ID', '/x/job/' || %L)
    ON CONFLICT ("entityType", "entityId") DO NOTHING
  $sql$, 'searchIndex_' || company, part, part, fixture_item, fixture_item, fixture_item, fixture_item);
END
$fixtures$;

\i packages/database/supabase/migrations/20261203093355_search-index-pageless-items.sql
\i packages/database/supabase/migrations/20261203093355_search-index-pageless-items.sql

DO $proof$
DECLARE
  company text := (SELECT value FROM fixture WHERE key = 'company');
  remaining text;
  kept int;
BEGIN
  EXECUTE format('SELECT string_agg("entityType" || '':'' || title, '','' ORDER BY title) FROM %I', 'searchIndex_' || company)
    INTO remaining;
  -- The Fixture row goes, once; the Part and the job row with the same id stay.
  IF remaining IS DISTINCT FROM 'job:J-SAME-ID,item:S-PART' THEN
    RAISE EXCEPTION 'unexpected search rows after two runs: %', remaining;
  END IF;
  SELECT count(*) INTO kept FROM util."migrationDeletedRow"
  WHERE "migration" = '20261203093355_search-index-pageless-items'
    AND "tableName" = 'searchIndex_' || company
    AND "row"->>'title' = 'S-FIXTURE';
  IF kept <> 1 THEN
    RAISE EXCEPTION 'expected the Fixture row kept once in util."migrationDeletedRow", found %', kept;
  END IF;
END
$proof$;

ROLLBACK;

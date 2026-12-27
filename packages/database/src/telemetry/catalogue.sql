-- Prints catalogue.json: what a usage report reads on an instance where nothing
-- is switched off, one table per line. tests/integration/sql/telemetry.test.sql
-- fails until the checked-in file matches, so a migration that adds a table,
-- or a field a report reads, shows the change in its own pull request.
-- Regenerate from the repository root after `pnpm db:migrate`:
-- psql "$SUPABASE_DB_URL" -X -q -At -f packages/database/src/telemetry/catalogue.sql > packages/database/src/telemetry/catalogue.json && pnpm exec oxfmt packages/database/src/telemetry/catalogue.json
BEGIN;
DELETE FROM telemetry.exclusion;
SELECT E'{\n' || string_agg(
    format('  %s: %s', to_jsonb(c."table"), to_jsonb(c.fields)),
    E',\n' ORDER BY c."table") || E'\n}'
FROM telemetry.catalogue() c;
ROLLBACK;

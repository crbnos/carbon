# telemetry

The usage report: one report per company per UTC day, built by the `telemetry` schema in `supabase/migrations/20261225100500_telemetry.sql`. The schema ships with the instance level `off`.

- `telemetry.report(company, from, to)`, `companies()` and `catalogue(company)` are the interface, with the report format. The rest of the schema is private and can change without its callers.
- A company's admin includes people's names, or leaves them out, in Settings > Security: `updateUsageReportNames` (`apps/erp/app/modules/settings/settings.server.ts`). The trigger in `20261225100502_telemetry-level-stamp.sql` refuses the change through the API.
- `telemetry_reader` is the role Carbon pulls with. `telemetry.open_reader()` takes the `public` schema from it and lets it log in; run it before the role gets a password. It refuses until the environment is set, in a controlled environment, and while the role can use any other schema that is not accepted by name (`p_accept`). Read what a schema's tables hold before you accept it, `net` above all. After that, a role made later needs `GRANT USAGE ON SCHEMA public`.
- A hash is the company's own: the same person or part number has another one in another company, so a company that includes names names nobody in the others' reports.
- At `on`, only the company's own employees get a name. A customer's or supplier's person in a portal is always a hash.
- `telemetry.off_period` holds when reporting was off: the instance or the company at `off`, or the company a sandbox. `report()` returns NULL for a day it was switched off for any part of, and leaves that day out of the census.
- `usage-report.schema.json` — the report format, version 1.
- `catalogue.json` — every table and field a report reads, as `telemetry.catalogue()` returns it.
- The tests are in `tests/integration/sql/telemetry.test.sql`: each `PASS` line says what it proves.

## When you add a table

- A table with `companyId` and `createdAt` is read from the release that adds it. Regenerate `catalogue.json` with the command in `catalogue.sql`, or the test fails.
- A table whose `id` is a part number (`part`, `material`), a user's id, or opens something without signing in (`externalLink`) joins the list in `telemetry.discovered_tables()`, so its ids leave as hashes. The test finds the first two, never the third.

## Never

- Never write a function of the schema with `SET search_path = ''`: Postgres then looks in the caller's `pg_temp` first for types, and the caller's code runs as the owner. Use `pg_catalog, pg_temp`.
- Never read a field that holds text a person typed, an amount or a price.
- Never send a user id or a part number: use `telemetry.person_hash` and `telemetry.record_hash`.

# End-to-end tests

| Folder | What it holds | Run |
| --- | --- | --- |
| `ui/` | Tests that drive the app in a browser | `pnpm --filter @carbon/e2e ui`, see `ui/README.md` |
| `database/` | Tests of the app against real Postgres and PostgREST, by ERP module | `SUPABASE_DB_URL=… pnpm --filter @carbon/e2e database` |
| `database/sql/` | What Postgres alone decides: row-level security, triggers, functions | `psql -f`, as CI's Database tests job does |
| `helpers/` | What the tests share; the ERP's unit tests import some as `@e2e/helpers/…` | |

A unit test lives beside the code it tests, not here. How to write each kind:
`.claude/rules/testing.md`.

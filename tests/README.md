# Tests

| Folder | What it holds | Run |
| --- | --- | --- |
| `database/` | Tests of the app against real Postgres and PostgREST, by ERP module | `SUPABASE_DB_URL=… pnpm --filter @carbon/tests database` |
| `database/sql/` | What Postgres alone decides: row-level security, triggers, functions | `psql -f`, as CI's Database tests job does |
| `e2e/` | This checkout's own end-to-end tests | see `e2e/README.md` |
| `support/` | Helpers shared with the ERP's unit tests (`@tests/support/…`) | |

A unit test lives beside the code it tests, not here. How to write each kind:
`.claude/rules/testing.md`.

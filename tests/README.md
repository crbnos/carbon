# Tests

| Folder | What it holds | Run |
| --- | --- | --- |
| `e2e/` | End-to-end tests: they drive the app in a browser | `crbn test --e2e`, see `e2e/README.md` |
| `integration/` | Integration tests: the app's code against real Postgres and PostgREST, by ERP module | `crbn test --integration` |
| `integration/sql/` | What Postgres alone decides: row-level security, triggers, functions | run by `crbn test --integration`, with `psql -f` |
| `helpers/` | What the tests share; the ERP's unit tests import some as `@tests/helpers/…` | |

Each run starts a test stack of its own (`packages/dev/src/services/test-stack.ts`). A unit test lives beside the code it tests, not here (`crbn test --unit`). How to write each kind: `.claude/rules/testing.md`.

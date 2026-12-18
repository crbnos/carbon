# @carbon/database

The schema and its generated types, the Postgres clients, the migrations, the managed SQL (row-level security, event system), and the pure rules that the apps, the jobs and SQL must agree on (posting, costing, planning, access).

## The rules are the test titles

```bash
# Unit tests beside the code
cd packages/database && pnpm exec vitest list
# One file's rules
cd packages/database && pnpm exec vitest list src/access
```

- The exports that need a real database are tested by ERP module in `tests/integration/`: mostly `tests/integration/platform/` (rows, sequences, authz sync, event attachments, the dataset wipe), `tests/integration/accounting/` (cutover reads, legacy documents), `tests/integration/quality/` (the inspection engine), `tests/integration/inventory/` and `tests/integration/production/`.
- What Postgres alone decides (policies, RLS helpers, SQL functions) is in `tests/integration/sql/`.
- A subpath whose rule is shared with another package is pinned there too: `packages/utils/src/field-registry.test.ts`, `packages/ee/src/workflows/seed-workflows.test.ts`.
- `src/datasets/` has its own guide.

## Rules no test proves yet

- A function handed a transaction joins it and does not open a second one (`withTransaction`).
- Every writer that ends machine time takes the device row lock, then the work center lock, before any event row (`lockMachinePress`).
- A saved grant is at most its page's `maxLevel`, and a save replaces the subject's whole set (`replaceGrants`).
- An account that `isAccountInUse` calls unused can be deleted.
- A time zone read that fails throws; it does not fall back (`getLocationTimeZone`).
- A lease run claims the schedule rows of rental agreements and lessee leases; a revenue recognition run claims the rest (`runTypeFilter`).
- A unit spawned under the `production` timing gets no serial number until its first touch (`getSpawnSerialNumber`).
- Strict backflush is off at a location that is not a Pull From location (`getStrictBackflushSettings`).

## Where to start reading

- Which subpaths exist: `exports` in `package.json`. Each maps to one file.
- A Postgres handle, the pool, a transaction: `getProcessPool`, `withTransaction` (`src/client.ts`).
- PostgREST-shaped reads and writes over Kysely: `selectRows` (`src/rows.ts`).
- A failed query from either client is a `DatabaseError`; `classify` gives its `kind` and `reason`, the one place a SQLSTATE is read (`src/database-error.ts`). From anything a caller holds: `describeCause` (`src/error-reason.ts`).
- A PostgREST query whose `await` gives a `Result`: `database(client)` (`src/postgrest/`).
- May this caller do this: `admits`, then `holdsGate` and `levelOf` (`src/access/`) (`packages/database/src/access/resolve.ts`).
- A table's policies: its rule in `src/authz/manifest.ts`.
- What fires on a table: its entry in `src/event-system/attachments.ts`.
- Where a status may move: its machine in `src/lifecycle/<table>.ts` (`./lifecycle`).
- Who writes a sales invoice's send state: `src/sales-invoice-send.ts`.

## Domain terms

- Generated — `src/types.ts` and `src/constants.ts`, written by `pnpm run generate:types`. `pnpm db:migrate` applies migrations and runs it.
- Managed SQL — SQL whose source is a file here, not a migration: the policies (`src/authz/manifest.ts`), the RLS helpers (`src/authz/helpers/`), the event-system functions (`src/event-system/functions/`), and the triggers (`src/event-system/attachments.ts`, bodies in `src/event-system/handlers/`). `pnpm db:migrate` syncs them locally. `pnpm --filter @carbon/database authz migration <name>` writes the migration that ships them; `authz check` reports drift. See `.claude/rules/authz-manifest.md`.
- Client-safe — a subpath with no `pg` import, safe in a browser bundle (`./postgrest`, `./database-error` and `./error-reason` are). The server half of a pair has a different name: `./access` and `./access-write`, `./account-import` and `./account-import-reads`, `./accounting-cutover` and `./accounting-cutover-reads`, `./inspection-verdict` and `./quality`, `./pick-order` and `./pick-order-reads`, `./sequence-tokens` and `./sequence`.
- SQL twin — a rule written once in TypeScript and once in SQL. Change both: `levelOf` and `util.access_level` (both pass `src/access/cases.json`), `interpolateSequenceDate` and `interpolate_sequence_date`, `planStripedUntrackedDraw` and `backflush_job_materials`.
- Page — the unit of permission. The registry is one file per module in `src/access/pages/`. A table belongs to a page, and RLS reads the same registry.
- Work center occupancy — `workCenterOccupancy`, one row per open Machine event on a work center, an operator's or the sensor's. Busy is derived from it, never stored.
- Realtime table — a table whose attachments entry lists `broadcast_table_changes`. `REALTIME_TABLES` is derived from it.
- Business date — today in the company's or the location's time zone: `getCompanyTimeZone` in TypeScript, `company_today` and `location_today` in SQL. `CURRENT_DATE` is the UTC date.
- Tables outside the convention — `scriptRun` has no `companyId`: it is the per-database ledger of one-off scripts. `notificationPreference`, `userModulePreference` and `pushSubscription` belong to one user: a single-column key, no `createdBy`, policy `owner("userId")`.
- `fetchAll` and `fetchAllRecords` — both page a query factory. `fetchAll` (`./fetch-all`) is serial; `fetchAllRecords` (root) is concurrent. An id list that grows with the data goes through `fetchAllByIds`.
- `TRANSITIONAL(#1958)` — marks code that exists only for app versions from before page permissions. Remove every marked piece together.

## Never

- Hand-edit a generated file, a generated authz migration or `src/authz/baseline.json`.
- Write a policy on a public table, a managed function or a call to `attach_event_trigger` in a migration. Edit the managed file.
- Import `@carbon/utils` or an app from here. The pure helpers live here because the posting builders need them, and `@carbon/utils` re-exports them.
- Open a second pool. Use `getProcessPool`, and end it only in a script that exits.
- Change `src/client.ts`, `src/audit.config.ts` or the `handlerType` CHECK without asking first.
- Change a per-company template row in `src/seed-data.ts` without a migration that reconciles existing companies; `seedCompany` runs only when a company is created.

## How it connects

- apps (`erp`, `mes`) — import the types, the pure subpaths and, on the server, `./client` and `./rows`. ERP services receive the Kysely handle.
- `@carbon/utils` — depends on this package and re-exports its precision, tax, lease and rental math and its error reasons. This package never imports it.
- `@carbon/planning` — runs MRP on `./mrp-engine` and takes `lockCompanyPlanning`. It depends on this package, so `src/seed-dev.ts` spawns the planner; it does not import it.
- `@carbon/ee` — owns the audit engine and the one grant writer (`writeAccessGrants`); the audit config and types stay here.
- `@carbon/jobs` — consumes the event queue (`./event`) and applies demo datasets (`./datasets`).
- `@carbon/config`, `@carbon/logger` — the only workspace packages this one depends on.
- CI — a change under `supabase/` is what deploys migrations and the one-off scripts (`.github/workflows/supabase.yml`).

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=@carbon/database
```

## Design records

- Tables, columns, migrations: `.claude/rules/conventions-database.md`, `.claude/rules/database-migration-patterns.md`, `.claude/rules/workflow-database-migration.md`
- Clients, transactions: `.claude/rules/database-patterns.md`
- Policies and helpers: `.claude/rules/authz-manifest.md`
- Claims and page permissions: `.claude/rules/authentication-system.md`
- Events and realtime: `.claude/rules/event-system.md`, `.claude/rules/realtime-system.md`
- Numbers: `.claude/rules/numeric-precision.md`
- Status moves: `.claude/rules/lifecycle.md`
- One-off scripts: `scripts/one-off/README.md`

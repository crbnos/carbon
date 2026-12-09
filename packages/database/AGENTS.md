# @carbon/database

## Rules no test proves yet

- A function handed a transaction joins it and does not open a second one (`withTransaction`).
- Every writer that ends machine time takes the device row lock, then the work center lock, before any event row (`lockMachinePress`).
- A saved grant is at most its page's `maxLevel`, and a save replaces the subject's whole set (`replaceGrants`).
- A time zone read that fails throws; it does not fall back (`getLocationTimeZone`).

## Domain terms

- Client-safe — a subpath with no `pg` import, safe in a browser bundle. The server half of a pair has a different name: `./access` and `./access-write`, `./account-import` and `./account-import-reads`, `./accounting-cutover` and `./accounting-cutover-reads`, `./inspection-verdict` and `./quality`, `./sequence-tokens` and `./sequence`.
- Tables outside the convention — `scriptRun` has no `companyId`: it is the per-database ledger of one-off scripts. `notificationPreference`, `userModulePreference` and `pushSubscription` belong to one user: a single-column key, no `createdBy`, policy `owner("userId")`.
- `fetchAll` and `fetchAllRecords` — both page a query factory. `fetchAll` (`./fetch-all`) is serial; `fetchAllRecords` (root) is concurrent. An id list that grows with the data goes through `fetchAllByIds`.
- `TRANSITIONAL(#1958)` — marks code that exists only for app versions from before page permissions. Remove every marked piece together.

## Never

- Open a second pool. Use `getProcessPool`, and end it only in a script that exits.
- Change `src/client.ts`, `src/audit.config.ts` or the `handlerType` CHECK without asking first.
- Change a per-company template row in `src/seed-data.ts` without a migration that reconciles existing companies; `seedCompany` runs only when a company is created.

## How it connects

- `@carbon/planning` — runs MRP on `./mrp-engine` and takes `lockCompanyPlanning`. It depends on this package, so `src/seed-dev.ts` spawns the planner; it does not import it.
- `@carbon/config`, `@carbon/logger` — the only workspace packages this one depends on.
- CI — a change under `supabase/` is what deploys migrations and the one-off scripts (`.github/workflows/supabase.yml`).

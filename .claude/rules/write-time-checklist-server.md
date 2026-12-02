---
paths:
  - "apps/*/app/**/*.server.ts"
  - "apps/*/app/**/*.service.ts"
  - "apps/*/app/routes/**"
  - "apps/mes/app/services/**"
  - "packages/jobs/src/**"
  - "packages/ee/src/**"
  - "packages/api/src/**"
  - "packages/database/supabase/migrations/**"
---

# Write-time checklist: server code

The server part of `write-time-checklist.md`: answer it the same way, before you write and again over the diff. Skip a line marked Only if unless its condition holds.

## Writes (service function, route action, engine, job)

- Does every UPDATE or DELETE carry each predicate you checked (status, companyId, location)? End it with `.select("id")` or `.returning(...)`. An empty result means "changed since read", never success. [database-patterns]
- Does one writer own each column? Grep for the existing writer and call it. Read the helper you call to its end: does it recompute a parent status, re-sequence, or notify?
- Is a bulk write one statement (`WHERE id = ANY(...) AND "companyId" = ... RETURNING id`) when every row gets the same value, or one transaction with `UPDATE ... FROM (VALUES ...)` and explicit casts when they differ? Never a per-row loop. Guard the empty list, and dedupe ids in the validator. [database-patterns]
- Is success derived from every outcome (applied, refused, failed), counted from the rows returned, not the ids sent?
- Only if the write sets a column with a coupled sibling (`quantity`/`scrapQuantity`, price/tax percent/tax amount, `dueDate`/`deadlineType`): is the sibling in the same write? [numeric-precision]
- Only if the write claims a status, then changes another document: does the claim return every column the change derives from, and does the change use those, not the request body? Does a failed claim's release surface its error?
- Only if it is a diff-sync (read, diff, write on a unique key): take `pg_advisory_xact_lock` on the scope before the read, restate the assumed row state in each DELETE or UPDATE, and compare jsonb structurally.
- Only if the write takes untracked stock out (a negative `itemLedger` row): when no bin was chosen, does the bin come from stock (`planUntrackedDraw`; `planHeldUntrackedDraw` for nonconforming or returned stock; `shipmentSourceBinChooser` for a document line), never NULL or "the first row"? Does a serial or batch row use the bin the unit holds stock in? Does a reversal book against the row it reverses? [`apps/erp/app/modules/inventory/docs/inventory-system.md`]
- Only if the batch emits an event: emit it once, after the batch.
- Only if a scheduled job short-circuits on "no work": does the predicate include every table the run writes, stale output included?

## Tenancy and permissions

- Does every supabase-js write carry `.eq("companyId", …)`, including inside a helper you call? A scoped read before it protects nothing. [database-patterns]
- In a `bypassRls` route, parse `action` or `intent` before `authorize` and pass that branch's level. Do not re-gate branches the task does not touch.
- Only if the table joins the authz manifest: explicit `read:`; `create/update/delete: false` for service-role-only writes; `ENABLE ROW LEVEL SECURITY` before the first policy. [authz-manifest]
- Only if a column holds a user id other than `createdBy`/`updatedBy`: is it an active employee of this company, checked before the write, with a field error on failure? [user-employee-job-relationships]
- Only if the page is location-scoped: `.eq("locationId", …)` on reads. A write to a record at another location is refused (409 for one record, not counted in a batch).
- Only if a SQL `SECURITY DEFINER` read: is `PERFORM assert_company_access(company_id)` the first statement? [authz-manifest]
- Only if you cloned a component from another module: grep the clone for the source module's name in `permissions.can`, `path.to.*` and `*_view`.

## Reads at volume

- Is every `.in()` list bounded by a page size or constant, never by a result set? Past about 100 ids, `chunkArray` it and re-sort. Embed over the FK instead of a second lookup. [database-patterns]
- Inside a loop, no per-id `.single()`. Read the batch before the loop, and `Promise.all` independent reads.
- Only if an engine or job deletes rows absent from a read: read with `fetchAllFromTable` or `fetchAll` and a deterministic `.order()`. A bare `.select()` or `.rpc()` stops at 1000 rows, and the diff deletes the rest.
- Only if the task writes SQL functions: `LANGUAGE sql` reads are `STABLE`; `CREATE OR REPLACE ... plpgsql` restates `SET search_path`; a signature change drops both signatures. [database-migration-patterns]

## Errors

- Is every `{ error }` read, including each element of a `Promise.all` and each service-function result? `?? []` only after the error branch has returned or thrown. [coding-conventions]
- A failed read or write logs with context and throws or returns an error. A loader must not render an empty list that looks like success. Rejected input logs `warn`.
- Bad input is never a 500. A ValidatedForm action validates with `validator(schema)` and returns a 422 field error. A JSON action uses `safeParse` and returns 400. Never `.parse()` on request input. [conventions-forms]
- Only if the action does follow-up work after a committed write: wrap it, `logger.error` it, report it in its own response bucket, and let `success` depend on it. Never 500 an action that already applied.
- Only if the table has a UNIQUE constraint: branch on `isUniqueViolation`. A form write returns a field error.
- Only if a scheduled job: an empty source list warns; "nothing due" stays silent.

## Migrations

- Every foreign key has an index (partial when nullable). Check the parent's key shape first; a composite reference needs a UNIQUE in the same migration. [database-migration-patterns]
- A `CREATE OR REPLACE FUNCTION` says `-- Forked from <file>` and keeps every guard the newest definition had. [workflow-database-migration]
- Only if a new table has a CHECK across nullable FK columns: add it to the dataset wipe and run `pnpm db:check:datasets`. [`packages/database/src/datasets/docs/onboarding-company-templates.md`]

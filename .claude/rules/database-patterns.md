---
paths:
  - "packages/database/src/**"
  - "apps/erp/app/modules/**/*.service.ts"
  - "apps/mes/app/services/**/*.service.ts"
---

# Database access patterns

Applies when a loader, action, service function or building block reads or writes the database. Postgres is reached two ways: supabase-js through PostgREST (row-level security applies) and Kysely over a `pg` pool (no RLS, used for transactions). There is no other ORM; do not add one.

## Do

- Scope every list query by `companyId`, even though RLS also does.
- Collect ids and make one `.in()` query instead of one query per row; read `error` before `data ?? []`. Keep an `.in()` list bounded (`chunkArray` past about 100 ids). Prefer an embed (`.select("*, salesOrderLine(*)")`) for rows the parent owns, and a view or RPC for aggregation.
- Put heavy or aggregate SQL in a Postgres function, defined in a migration, called with `client.rpc(...)`.
- Read through the Supabase client; Kysely has no auth context.

### Transactions (Kysely)

- Use a transaction when partial application would be a bug: a bulk reorder, parent and child rows, denormalized counters. Do not use one for a single write (already atomic), for reads, or for idempotent fan-out where a retry is cheap.
- Prefer a Kysely transaction: the logic stays typed, testable TypeScript. Use an RPC when the same atomic write must be callable through PostgREST (the public API) or is truly set-based.
- In a building block that may be handed a transaction, open one with `withTransaction(db, fn)` (`@carbon/database/client`), never `db.transaction()`: Kysely refuses a nested `transaction()`, and joining lets the caller commit with it.
- Catch Kysely errors with `try/catch`; it throws and rolls back.
- Write each logical change as one set-based statement (`UPDATE … FROM (VALUES …)`, `.in()`, a join), never a per-row `UPDATE` loop.
- Reorder rows with `updateSortOrder` (`apps/erp/app/modules/shared/shared.service.ts`) behind a thin per-table wrapper. Publish only the wrappers as service functions; fill `companyId` and `userId` from the context (`ctx.company.id`, `ctx.auditUserId`), never from the input.
- In raw `sql`, reference a column with `sql.ref(column)`; Kysely's builder already quotes reserved names.
- Order by createdAt only with a tiebreak (sortOrder, then id): rows one transaction inserts share NOW(), and an UPDATE moves a tied row to the end of the heap.
- On a Kysely insertInto/updateTable, JSON.stringify a jsonb value that can be an array (priceTrace): pg binds a JS array as a Postgres array literal, which jsonb rejects.

## Never

- Never chain supabase-js writes and call it a transaction. Each call is its own request; there is no rollback. `Promise.all` over them is no better.
- Never fix an N+1 with `Promise.all`; it trades waiting for a burst that drains the pool.
- Never re-create the client options ad hoc, and never widen `storageReadFetch` to database calls; it would multiply the SDK's own retries.
- Never set "supportsCancellation" in an app's `vercel.json`. It also terminates the function when the client disconnects, and the app is one function, so actions would die mid-write.
- Never open a second pool, and never raise the per-process pool size to fix load: the real bound is the Supabase pooler's client limit across every instance.
- Never publish the generic reorder helper as a tool.
- Never hand-edit `packages/database/src/types.ts`; regenerate it with `pnpm db:types` (after merging branches that add migrations too).
- Never embed a composite `(fkId, companyId)` foreign key as `alias:fkColumn(...)`; PostgREST answers PGRST200. Embed by table name: `supplier(id, name)`.
- Never spread a present-but-`undefined` key into a supabase-js `.insert()`: PostgREST writes NULL, not the column DEFAULT. Set the value or `sanitize(...)` the row.

## Copy from

- A reorder end to end: `updatePurchaseOrderLineOrder` in `purchasing.service.ts` and `purchasing.server.ts`; the legacy route `apps/erp/app/routes/x+/purchase-order+/$orderId.line-order.tsx`.
- A Kysely write that joins a caller's transaction: `upsertPickMethodWithShelfLife`, `createMakeMethodVersion` (`apps/erp/app/modules/items/items.service.ts`).
- A link table scoped through its parent: `syncAssemblyInstructionToOperation` in `apps/erp/app/modules/production/production.service.ts`.
- One lookup instead of N: `getWorkflowVersionNumbers`, `getWorkflowRunRecordNames` (`apps/erp/app/modules/workflows/workflows.service.ts`).

## Terms

- RLS — the real boundary for supabase-js clients; `authorize` is the only gate for service-role and Kysely paths. Policies are in `packages/database/src/authz/` (`authz-manifest.md`). An API key counts only while it holds a grant above None in its company.

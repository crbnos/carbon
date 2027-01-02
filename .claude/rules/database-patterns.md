---
paths:
  - "packages/database/src/**"
  - "apps/erp/app/modules/**/*.service.ts"
  - "apps/mes/app/services/**/*.service.ts"
---

# Database access patterns

Applies when a loader, action, service function or building block reads or writes the database. Postgres is reached two ways: supabase-js through PostgREST (row-level security applies) and Kysely over a `pg` pool (no RLS, used for transactions). There is no other ORM; do not add one.

## Do

- In a loader or action, get the clients from `authorize(request, { "<page>": "<level>" })` (`@carbon/auth/auth.server`). It checks the page claims, redirects on denial, handles API keys, and returns `client`, `companyId`, `userId` (the effective user) and `sessionUserId`.
- Pass `bypassRls: true` only when the work needs the service role; it is honored for employees only.
- In a migrated action call `authorize(request)` with no gate. The service function takes its clients from its context: `ctx.asCaller.supabase`, `ctx.asSystem.supabase`, `ctx.asSystem.pg`.
- Put database logic in module files: `defineServiceFn` operations in `{module}.server.ts`, building blocks in `{module}.service.ts` (MES: `apps/mes/app/services/`). See `module-files.md`.
- Make a building block take the client first and return supabase's `{ data, error }` without throwing. The service function reads `error` (`unwrap`, `paged` from `@carbon/api/service-tools.server`, or a refusal); a legacy route turns it into `flash(request, error(...))`.
- Scope every list query by `companyId`, even though RLS also does.
- Give list endpoints `GenericQueryFilters` and run them through `setGenericQueryFilters` (`~/utils/query`).
- Count lists with `{ count: LIST_COUNT }` (estimated), not `"exact"`. A paged list counts with `listCount(args)`, which asks for exact only in the table's separate count request (`table-infinite-scroll.md`). The reason is on `LIST_COUNT` in `apps/erp/app/utils/query.ts`.
- On an endpoint backed by a large view, select its `*_LIST_COLUMNS` constant, not `*`, and add a new column to it.
- Strip empty values with `sanitize(...)` before an insert or update.
- Collect ids and make one `.in()` query instead of one query per row; read `error` before `data ?? []`. Keep an `.in()` list bounded (`chunkArray` past about 100 ids). Prefer an embed (`.select("*, salesOrderLine(*)")`) for rows the parent owns, and a view or RPC for aggregation.
- Page a large result with `fetchAllFromTable`, `fetchAll` or `fetchAllRecords`, without a count; page a growing id list with `fetchAllByIds` (see `packages/database/AGENTS.md`).
- Put heavy or aggregate SQL in a Postgres function, defined in a migration, called with `client.rpc(...)`.
- Read through the Supabase client; Kysely has no auth context.

### Transactions (Kysely)

- Use a transaction when partial application would be a bug: a bulk reorder, parent and child rows, denormalized counters. Do not use one for a single write (already atomic), for reads, or for idempotent fan-out where a retry is cheap.
- Prefer a Kysely transaction: the logic stays typed, testable TypeScript. Use an RPC when the same atomic write must be callable through PostgREST (the public API) or is truly set-based.
- Make `db: Kysely<KyselyDatabase>` the first argument of a building block. A service function passes `ctx.asSystem.pg`; a route that calls the building block directly passes `getDatabaseClient()` (`apps/erp/app/services/database.server.ts`).
- In a building block that may be handed a transaction, open one with `withTransaction(db, fn)` (`@carbon/database/client`), never `db.transaction()`: Kysely refuses a nested `transaction()`, and joining lets the caller commit with it.
- Catch Kysely errors with `try/catch`; it throws and rolls back.
- Scope every Kysely statement by `companyId`, and by the parent document id whenever row ids come from the request. The route cannot check which rows the ids name. Scope a link table with no `companyId` through its parent with a subquery.
- Write each logical change as one set-based statement (`UPDATE … FROM (VALUES …)`, `.in()`, a join), never a per-row `UPDATE` loop.
- Build a statement with Kysely's query builder, so the compiler checks every table and column: `eb.or([eb.exists(selectFrom(…).whereRef(…)), …])` for "does any record name this row", `updateTable(…).from(values(rows, "v", types))` and `insertInto(…).expression(selectFrom(…).crossJoin(values(…)))` for set-based writes (`values` from `@carbon/database/client`; `writeDeliverySchedule` in `sales.service.ts` uses both). Use raw `sql` only for a part the builder cannot express, and say why in a comment.
- Reorder rows with `updateSortOrder` (`apps/erp/app/modules/shared/shared.service.ts`) behind a thin per-table wrapper. Publish only the wrappers as service functions; fill `companyId` and `userId` from the context (`ctx.company.id`, `ctx.auditUserId`), never from the input.
- In raw `sql`, reference a column with `sql.ref(column)`; Kysely's builder already quotes reserved names.
- Order by createdAt only with a tiebreak (sortOrder, then id): rows one transaction inserts share NOW(), and an UPDATE moves a tied row to the end of the heap.
- On a Kysely insertInto/updateTable, JSON.stringify a jsonb value that can be an array (priceTrace): pg binds a JS array as a Postgres array literal, which jsonb rejects.

## Never

- Never chain supabase-js writes and call it a transaction. Each call is its own request; there is no rollback. `Promise.all` over them is no better.
- Never fix an N+1 with `Promise.all`; it trades waiting for a burst that drains the pool.
- Never read `data` without `error`; a failed read is `data: null`, and `?? []` turns it into "none".
- Never re-create the client options ad hoc, and never widen `storageReadFetch` to database calls; it would multiply the SDK's own retries.
- Never set "supportsCancellation" in an app's `vercel.json`. It also terminates the function when the client disconnects, and the app is one function, so actions would die mid-write.
- Never open a second pool, and never raise the per-process pool size to fix load: the real bound is the Supabase pooler's client limit across every instance.
- Never publish the generic reorder helper as a tool.
- Never hand-edit `packages/database/src/types.ts`; regenerate it with `pnpm db:types` (after merging branches that add migrations too).
- Never embed a composite `(fkId, companyId)` foreign key as `alias:fkColumn(...)`; PostgREST answers PGRST200. Embed by table name: `supplier(id, name)`.
- Never spread a present-but-`undefined` key into a supabase-js `.insert()`: PostgREST writes NULL, not the column DEFAULT. Set the value or `sanitize(...)` the row.
- Never interpolate an outside value (external id, part number, user text) into an `.or()` filter string; quote it with `quoteFilterValue` or run one `.eq()`/`.in()` per column.

## Enforced by a check

- A supabase-js result is never read without its error: `no-discarded-query-error`.
- A list's columns and cursor fields are in the columns its endpoint selects: `list-select-covers-columns`.
- Every Kysely `updateTable`/`deleteFrom` in app and job code has a `companyId` predicate: `no-unscoped-kysely-write`.
- A `*.service.ts` never builds a database client: `carbon/no-db-client-in-service`.
- The compiled reorder SQL: `apps/erp/app/modules/shared/sort-order.test.ts`.

## Copy from

- A reorder end to end: `updatePurchaseOrderLineOrder` in `purchasing.service.ts` and `purchasing.server.ts`; the legacy route `apps/erp/app/routes/x+/purchase-order+/$orderId.line-order.tsx`.
- A Kysely write that joins a caller's transaction: `upsertPickMethodWithShelfLife`, `createMakeMethodVersion` (`apps/erp/app/modules/items/items.service.ts`).
- A link table scoped through its parent: `syncAssemblyInstructionToOperation` in `apps/erp/app/modules/production/production.service.ts`.
- One lookup instead of N: `getWorkflowVersionNumbers`, `getWorkflowRunRecordNames` (`apps/erp/app/modules/workflows/workflows.service.ts`).

## Terms

- Client factories — `getCarbon` (anon key plus the user's JWT), `getCarbonServiceRole` (bypasses RLS), `getCarbonAPIKeyClient` (a `carbon-key`), in `packages/auth/src/lib/supabase/`. All set a 25 s database timeout and rely on supabase-js's read retries (a write is never replayed). Storage reads go through `storageReadFetch`: 25 s for headers, two retries on a 5xx or a dropped connection.
- Request binding — every Supabase client built during a request is bound to it (`requestFetch`, found through `currentRequest()`): at most 8 calls in flight per request across its clients (`REQUEST_CONCURRENCY`). On a GET, the request's abort cancels reads in flight and fails later ones with an `AbortError`; writes, auth and function calls are never tied to it. On Vercel the signal never fires.
- Process pool — one pool of 16 connections per Node process (`getProcessPool`), shared by the app client, the jobs (`getJobDatabaseClient`) and scripts. `traceConnectionWaits` records the waits; `attachDatabasePool` keeps a Vercel instance alive until idle connections close.
- RLS — the real boundary for supabase-js clients; `authorize` is the only gate for service-role and Kysely paths. Policies are in `packages/database/src/authz/` (`authz-manifest.md`). An API key counts only while it holds a grant above None in its company.

## See also

- `.claude/rules/conventions-services.md`, `.claude/rules/module-files.md`
- `.claude/rules/concurrency.md` — locks, status writes, running totals
- `.claude/rules/realtime-system.md` — realtime is not covered here
- `packages/database/AGENTS.md`

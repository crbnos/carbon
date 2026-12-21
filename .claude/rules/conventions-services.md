---
paths:
  - "apps/erp/app/modules/**/*.service.ts"
  - "apps/erp/app/modules/**/*.server.ts"
  - "apps/erp/app/modules/*.server.ts"
  - "apps/mes/app/services/**"
---

# Services Conventions

Applies when you write an ERP service function (a `defineServiceFn` const in `{module}.server.ts`), a building block in `{module}.service.ts`, or an MES service. Which file holds what is in `module-files.md`; which database client to use is in `database-patterns.md`.

## Do

- Put MES services flat in `apps/mes/app/services/{name}.service.ts`, and MES server-only helpers in `{name}.server.ts` beside them. MES has no `modules/` tree.
- In `run`, return the value or a refusal from `@carbon/errors`. Callers get a `Result`, never a throw.
- Give `permission` each page the function needs and the lowest level there, named through `Permissions` (`Permissions.Inventory.Receipts.Edit`); several pages, all needed, are `Permissions.all(Permissions.Sales.Returns.Edit, Permissions.Quality.Issues.Create)`; any one of them, `Permissions.some(...)`. Never write the literal (`gate-via-permissions`). The page is the one that owns the table the function writes (else reads), or the page whose route calls it.
- Gate on `"employee"` only for a read every screen needs (locations, units), and only when RLS lets every employee read every table it touches.
- Gate a table several pages share (`item` by type, `memo` by party) on the row: `rowRule(table, level, { id })`, or `itemRule` for items. Gate a list with no one row on `anyOfRule(table, level)`.
- Check an id that only `run` can name (one inside a list of objects) with `ctx.check(rule, input)`.
- In a write gated on `"employee"`, or gated narrower than its writes need, also return the refusal of `refuseKeyWithout(ctx, required)` so a read-only API key cannot write.
- Refuse on a gate the data decides (a contract's posting mode in `confirmContract`, reopening a completed transfer in `setStockTransferStatus`) with `ctx.lacks(gate)`: it gives the `ForbiddenError` that names the pages the caller needs, or null; return it. Never hand-write a forbidden after `ctx.can`. Keep `ctx.can(required)` for a decision that is not a refusal.
- Gate an action on the page it is done on. Creating a record another page owns needs that page too (`ctx.lacks`, or both pages in the gate). A side effect another page owns (a journal, the inventory ledger, a posting) is written as the system once the gate passed.
- Export a gate that a button and a function share once, in `{module}.models.ts`, as an alias of its `Permissions` entries (`returnLineEscalateGate`).
- Before an RLS-bypassing write keyed on an id the caller sent, call `refuseUnlessOwned(ctx, table, match)`.
- Scope every `ctx.asSystem.supabase` or `ctx.asSystem.pg` query by `ctx.company.id`. Neither applies RLS.
- Write `ctx.auditUserId` to `createdBy` and `updatedBy`. Pass `ctx.company.id` and `ctx.auditUserId` to building blocks, never values from the input.
- Read where a request came from with `ctx.origin`, never from an input field. A job, a workflow or a posting passes `NO_ORIGIN`.
- Run a multi-row or multi-table write in `ctx.transaction(async (tx) => …)` and read its `Result`.
- In a route that needs the context itself (a stream, a building block that takes `ctx`), build it with `serviceContext(auth)`. A caller with no session (a public share link) uses `systemContext(...)`.
- Publish an operation with `@mcp` only when it is safe with nothing but its input. The API runs the gate and `run`, nothing the route does around the call.
- Use `@mcp read` on a read gated on `"employee"`, or gated on View with a name that does not start with a read verb (`get`, `list`, `search`, `check`, `preview`, `suggest`, `expand`). Use `@mcp write` on a write gated on View alone whose name starts with one. Use `@mcp destructive` to force DESTRUCTIVE.
- Write the TSDoc: the summary line is the title, `@remarks` the description, `@param name - text` an input field.
- Give a building block the client as its first argument: `client: SupabaseClient<Database>`, or `db: Kysely<KyselyDatabase>` for a transaction.
- Or take `client: DatabaseClient` (`@carbon/database/postgrest`) and return the query; the operation returns its `Result`. Copy the units of measure in `items/items.service.ts`.
- Return the raw supabase `{ data, error }` from a building block. No `try/catch`, no `if (error) throw`.
- When a building block refuses, throw a refusal from `@carbon/errors` (`throw new NotFoundError({ message })`). The gate, `ctx.transaction` and the posting runner give it back as it is.
- Use `.single()` when exactly one row is expected and `.maybeSingle()` for zero or one.
- Give a list `companyId` and a `GenericQueryFilters` argument, select with `{ count: listCount(args) }`, scope it by `.eq("companyId", companyId)` even under RLS, and run `setGenericQueryFilters(query, args, [defaultSort])`.
- Read an unpaginated full list (a select dropdown) with `fetchAllFromTable` from `@carbon/database`.
- Name building blocks `get{Thing}`, `get{Things}` (paged), `get{Things}List` (full), `upsert{Thing}`, `insert{Thing}` (no update path), `delete{Thing}`.
- After an insert or update, return the row with `.select("id")` (or `"id, name"`) and `.single()`.
- Wrap an update payload in `sanitize(...)`: it turns `undefined` into null, so leave out a key you do not mean to clear.
- In a Kysely building block, scope by `companyId`, and by the parent document id when row ids come from the request, in the SQL itself.
- Get a document number with `getNextSequence(client, table, companyId)` and check `error` before using `data`.
- Put heavy or aggregate logic in an RPC (`client.rpc("fn_name", { ... })`) defined in a migration.

## Never

- Never use `permission: {}`. Write `"employee"`.
- Never write a single statement in a transaction: one write is already atomic.
- Never query once per row in a loop. Write one statement (`updateSortOrder` is one `UPDATE … FROM (VALUES …)`).
- Never write counter code for a caller-supplied document number. The `sync_advance_document_sequence` interceptor moves the sequence past it.
- Never call `tx.asCaller` inside `ctx.transaction`: that client is outside the transaction and throws.
- Never widen another page's database rule (`alsoWrittenBy`) so a side-effect write passes (`authz-manifest.md`).
- Never pass an omitted NOT NULL field through `sanitize` on an update: it turns `undefined` into null and the UPDATE fails. Drop the key; give the default only on insert.

## Enforced by a check

- `carbon/service-fn-file`: only service functions in `{module}.server.ts`, and no `permission: {}`.
- `carbon/route-action-shape`: no client, Kysely or `invokePosting` write in an ERP route.
- `carbon/no-db-client-in-service`: a building block takes `db`; it never builds a Kysely client or a `pg` pool.
- `no-unscoped-kysely-write`: a Kysely `updateTable` or `deleteFrom` carries a `companyId` predicate.
- `carbon/no-raw-or-search`: search several columns with `query.or(searchFilter([...], term))`, never a template literal.
- `carbon/no-try-catch-in-operation`: an operation reads a failure it handles with `Result.tryPromise`, never `try/catch` or `.catch()`.
- `carbon/no-server-fn-error`: a building block or posting engine refuses with a refusal class.

## Copy from

- Service function and its TSDoc: `getCustomers` in `apps/erp/app/modules/sales/sales.server.ts`.
- Building blocks: `getCustomer`, `getCustomers`, `getCustomersList`, `upsertCustomer`, `insertCustomerContact`, `deleteCustomer` in `apps/erp/app/modules/sales/sales.service.ts`.
- Kysely reorder: `updateQuoteLineOrder` (sales service) and `updateSortOrder` in `apps/erp/app/modules/shared/shared.service.ts`.
- MES zero-or-one read: `getOpenClockEntry` in `apps/mes/app/services/people.service.ts`.
- Context, gate and transaction: `ServiceContext` and `defineServiceFn` in `packages/api/src/service-fn.server.ts`; `rowRule`, `anyOfRule` in `packages/api/src/permissions.ts`; `admits` in `packages/database/src/access/admits.ts`.
- MCP classification from the permission: `classify` in `scripts/lib/service-fn-metadata.ts`.
- `refuseUnlessOwned`: `apps/erp/app/modules/shared/shared.service.ts`.
- A side effect as the system: `postMemo` (`invoicing.server.ts`). Another page's gate the data decides: `addChangeNoticeAffectedItem` (`items.server.ts`). Both pages in the gate: `escalateReturnOrderLine` (`sales.server.ts`).
- `serviceContext`, `systemContext`, `NO_ORIGIN`: `apps/erp/app/modules/service-context.server.ts`.

## See also

- `.claude/rules/module-files.md`, `.claude/rules/database-patterns.md`, `.claude/rules/concurrency.md`

---
paths:
  - "apps/erp/app/modules/**/*.service.ts"
  - "apps/erp/app/modules/**/*.server.ts"
  - "apps/erp/app/modules/*.server.ts"
  - "apps/mes/app/services/**"
---

# Services Conventions

## Do

- Give `permission` each page the function needs and the lowest level there: `{ "inventory.receipts": "Edit" }`. The page is the one that owns the table the function writes (else reads), or the page whose route calls it.
- Gate on `"employee"` only for a read every screen needs (locations, units), and only when RLS lets every employee read every table it touches.
- Gate a table several pages share (`item` by type, `memo` by party) on the row: `rowRule(table, level, { id })`, or `itemRule` for items. Gate a list with no one row on `anyOfRule(table, level)`.
- Check an id that only `run` can name (one inside a list of objects) with `refusalOf(ctx, rule, input)`.
- In a write gated on `"employee"`, or gated narrower than its writes need, also call `refuseKeyWithout` so a read-only API key cannot write.
- Check a permission the data decides (a posting mode, reopening a completed transfer) with `ctx.can(required)`.
- Before an RLS-bypassing write keyed on an id the caller sent, call `refuseUnlessOwned(ctx, table, match)`.
- Read where a request came from with `ctx.origin`, never from an input field. A job, a workflow or a posting passes `NO_ORIGIN`.
- Run a multi-row or multi-table write in `ctx.transaction(async (tx) => …)`. Return a `CarbonError` to roll back.
- In a route that needs the context itself (a stream, a building block that takes `ctx`), build it with `serviceContext(auth)`. A caller with no session (a public share link) uses `systemContext(...)`.
- Use `@mcp read` only on a read gated on `"employee"`. Use `@mcp destructive` to force DESTRUCTIVE.
- Give a building block the client as its first argument: `client: SupabaseClient<Database>`, or `db: Kysely<KyselyDatabase>` for a transaction.
- Return the raw supabase `{ data, error }` from a building block. No `try/catch`, no `if (error) throw`.
- Give a list `companyId` and a `GenericQueryFilters` argument, select with `{ count: "exact" }`, scope it by `.eq("companyId", companyId)` even under RLS, and run `setGenericQueryFilters(query, args, [defaultSort])`.
- Read an unpaginated full list (a select dropdown) with `fetchAllFromTable` from `@carbon/database`.
- Name building blocks `get{Thing}`, `get{Things}` (paged), `get{Things}List` (full), `upsert{Thing}`, `insert{Thing}` (no update path), `delete{Thing}`.
- After an insert or update, return the row with `.select("id")` (or `"id, name"`) and `.single()`.
- Get a document number with `getNextSequence(client, table, companyId)` and check `error` before using `data`.

## Never

- Never write a single statement in a transaction: one write is already atomic.
- Never query once per row in a loop. Write one statement (`updateSortOrder` is one `UPDATE … FROM (VALUES …)`).
- Never write counter code for a caller-supplied document number. The `sync_advance_document_sequence` interceptor moves the sequence past it.
- Never pass an omitted NOT NULL field through `sanitize` on an update: it turns `undefined` into null and the UPDATE fails. Drop the key; give the default only on insert.

## Copy from

- Service function and its TSDoc: `getCustomers` in `apps/erp/app/modules/sales/sales.server.ts`.
- Building blocks: `getCustomer`, `getCustomers`, `getCustomersList`, `upsertCustomer`, `insertCustomerContact`, `deleteCustomer` in `apps/erp/app/modules/sales/sales.service.ts`.
- Kysely reorder: `updateQuoteLineOrder` (sales service) and `updateSortOrder` in `apps/erp/app/modules/shared/shared.service.ts`.
- MES zero-or-one read: `getOpenClockEntry` in `apps/mes/app/services/people.service.ts`.
- Context, gate and transaction: `ServiceContext` and `defineServiceFn` in `packages/api/src/service-fn.server.ts`; `rowRule`, `anyOfRule` in `packages/api/src/permissions.ts`; `admits` in `packages/database/src/access/admits.ts`.
- MCP classification from the permission: `classify` in `scripts/lib/service-fn-metadata.ts`.
- `refuseKeyWithout`, `refuseUnlessOwned`: `apps/erp/app/modules/shared/shared.service.ts`.
- `serviceContext`, `systemContext`, `NO_ORIGIN`: `apps/erp/app/modules/service-context.server.ts`.

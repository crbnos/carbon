---
paths:
  - "apps/erp/app/modules/**/*.service.ts"
  - "apps/erp/app/modules/**/*.server.ts"
  - "apps/erp/app/modules/*.server.ts"
  - "apps/mes/app/services/**"
---

# Services Conventions

How to **write a service function** — the typed data-access layer between routes and
the database. The cross-cutting client/RLS/transaction story (which client, Kysely vs
supabase-js, RPCs, generated types) lives in
[database-patterns.md](database-patterns.md); this file is about the function shape.

## Where they live

- **ERP**: every operation is a `defineServiceFn` const in
  `apps/erp/app/modules/{module}/{module}.server.ts`. The queries and writes it
  calls are building blocks in `{module}.service.ts`. File layout, naming and
  the checks that enforce them: [module-files.md](module-files.md).
- **MES**: flat under `apps/mes/app/services/{name}.service.ts`
  (e.g. `apps/mes/app/services/people.service.ts`). **Not** under a `modules/`
  tree. MES also has `{name}.server.ts` files in the same dir for server-only
  helpers, hence the `apps/mes/app/services/**` glob.

## Operations: `defineServiceFn`

Each operation a route, the API, MCP or a workflow can run is one
`defineServiceFn` const (`@carbon/api/service-fn.server`), so a tool does
exactly what the button does. Plan:
`.ai/plans/2026-10-15-service-function-migration.md`.

```ts
/**
 * Cancel a job.                      ← the title (API, MCP)
 *
 * @remarks
 * What it does, in order.            ← the description
 *
 * @mcp destructive                   ← published, labelled destructive
 */
export const cancelJob = defineServiceFn({
  input: z.object({ jobId: z.string() }),
  permission: { "production.jobs": "Edit" },
  async run(ctx, { jobId }) {
    // ...
    if (!update.updated) return ctx.error("conflict", "The job's status changed");
    return { jobId };
  }
});
```

- **Result**: callers get `{ data, error }`, never a throw. `run` returns its
  value or `ctx.error(category, message, cause)`; a throw becomes `internal`
  with the cause logged and withheld. The error union is inferred.
- **Gate**: every ENTRY call is checked against `permission` for its actor
  (`user` claims, `apiKey` scopes; `system` passes). A gate names each page
  it needs and the lowest level there, `{ "inventory.receipts": "Edit" }`
  (`PageGate`, `Partial<Record<PageId, GateLevel>>`, typed by the registry,
  `@carbon/database/access`); two entries need both. The check is `admits`
  (`@carbon/database/access`), the caller check routes share. The check
  reads the level's highest action (`inventory.receipts_update` for Edit). A
  page is the one that owns the table the function writes (else reads), or
  the page whose route calls it. `"employee"` (the same as
  `{}`) admits an employee of the company or an API key holding some grant
  there, never a customer or supplier portal account or a user with no role (a read every screen needs, such as locations or
  units; RLS still filters the rows). Use it only when every table the read
  touches is one RLS lets every employee read. `"system"` admits only the
  system actor, `{ by, rules }` keys the rule on an input field. A table
  several pages share (`item` by type, `memo` by party,
  `revenueRecognitionRun` by type) gates on the row: `rowRule(table, level,
  { id, from?, path? })` (`@carbon/api/permissions`; the ERP's
  `itemRule(level, { id, from?, path? })` in `items.service.ts`) reads the
  row the input names, through `path` hops, and requires the page its type
  picks. A list with no one row is `anyOfRule(table, level)` (any one page;
  RLS filters the rows). An id `run` alone can name (one inside a list of
  objects, or an item OR a make method) is checked there with
  `refusalOf(ctx, rule, input)`.
  `permission: {}` is refused by `service-fn-file`: write `"employee"`. Any
  key holding a grant in the company passes `"employee"`, even a read-only
  one, so a write on it also calls `refuseKeyWithout` (`shared/shared.service.ts`); so
  does a write gated narrower than what its writes need (it checks the wider gate
  with `ctx.can` inside). The
  user actor carries `role` for this check: `requirePermissions` returns it,
  and a workflow runs only while its owner is an employee
  (`readOwnerPermissions`). A call made from inside another function's
  `run` is not checked again, except that a `"system"` function still admits
  only the system actor.
- **Context**: `ctx.asCaller.supabase` (RLS), `ctx.asSystem.supabase` /
  `ctx.asSystem.pg` (no RLS: scope every query by `ctx.company.id`), `ctx.kv`,
  `ctx.auditUserId` for `createdBy` / `updatedBy`. `ctx.can(required)` (`admits`; a gate,
  a list, `{ anyOf }`, `"employee"` or `"system"`) checks a permission the data decides (a posting mode, reopening a completed
  transfer). Before an RLS-bypassing write keyed on an id the caller sent,
  `refuseUnlessOwned(ctx, table, match)` (`shared/shared.service.ts`) returns
  a refusal unless the row is the company's.
- **Refusals name the page**: a refused gate returns `forbidden` with a `needsAccess`
  reason in `detail.reason` (`needsAccessOf`, `@carbon/api/permissions`, through `gateReason` in `@carbon/utils`, which route refusals share). The reason names
  the pages of the gate the author wrote, not the widened read gate. For a row rule it
  names the pages the rows resolved to. `"system"` and `"employee"` keep the plain
  sentence. For a gate the data decides, `const refused = ctx.refusal(gate)` returns
  null when the actor passes and else the same `forbidden` error with the reason for
  that gate; return it. Keep `ctx.can` for a decision that is not a refusal. An RLS
  refusal (`42501`) names the pages that write the table. When the actor holds Edit on
  none of them, RLS refused by design (a gate that admits the read and leaves the write
  to RLS): the reason asks for Edit and the function logs it at `warning`. When the actor
  holds Edit on one, it is drift between the gate and RLS: no level, logged at `error`.
- **Request origin**: `ctx.origin` holds the request's `ip`, `city` and
  `userAgent` (`RequestOrigin`). `originOf(request)` (`@carbon/utils`) reads
  them from the headers: the IP through `getClientIp`, the city from
  `X-Vercel-IP-City`, the user agent from `User-Agent`. Whatever authenticates
  a request puts its origin on the caller it returns: `authorize(request)`,
  the Onshape panel's caller, and the API-key and OAuth contexts of the HTTP
  API route (`api+/v1+/$.ts`) and the MCP route (`api+/mcp+/_index.ts`).
  `serviceContext(auth)` reads `auth.origin`. A job, a workflow or a posting
  passes `NO_ORIGIN`. The
  user agent, and the city off Vercel, are what the caller sent. An operation that emails or
  audits where a request came from reads `ctx.origin`, never an input field:
  an input field lets an API caller write any address into the audit log.
- **Transactions**: `ctx.transaction(async (tx) => …)` on `asSystem.pg`. A
  returned `CarbonError` rolls back; a nested call joins the open
  transaction; `tx.asCaller` throws, because that client is outside it.
- **Routes**: `const { api } = await authorize(request, gate?)` (`@carbon/auth/auth.server`)
  authenticates the caller and returns it with the router: `api.production.cancelJob(input)`
  resolves to the result, its error a plain `{ category, message, status }`.
  A route that needs the context itself (a stream, a building block that takes
  `ctx`) builds it with `serviceContext(auth)`
  (`modules/service-context.server.ts`); a caller with no session (a public
  share link) uses `systemContext({ companyId, companyGroupId, onBehalfOf })`.
- **Published**: `@mcp` in the TSDoc publishes the const as the MCP tool
  `{module}_{name}` and `POST /api/v1/{module}/{name}`. The permission decides
  the classification (View alone → READ, Full → DESTRUCTIVE, else WRITE);
  `@mcp read` forces READ (a read gated on `"employee"`; on a gate whose level
  holds a write it fails generation), `@mcp destructive` forces DESTRUCTIVE. `@param name - text` describes an input field. Publish
  an operation only when it is safe with nothing but its input: the API runs
  the gate and `run`, nothing the route does around the call.
- **Enforced**: `route-action-shape` (`@carbon/checks`) fails a new client,
  Kysely or `invokePosting` write in an ERP route; `service-fn-file` fails
  anything but service functions in `{module}.server.ts`.

## An action belongs to the page it is done on

The cross-page rule. Apply it to every action that writes a table another page owns.

1. **The action's own page gates it.** The service function's `permission` names that page.
2. **Creating a record that belongs to another page needs that page too.** Examples: a part
   from a change notice, a quality issue from a return line. The function checks it up
   front with `ctx.refusal`, or names both pages in its gate. The button
   reads the same shared gate constant.
3. **Side-effect writes owned by another page do not need that page.** Examples: journals,
   the inventory ledger, accounting figures, postings. After its own gate passes, the
   action writes them through the system connection (`ctx.asSystem` or a posting).
4. **Never widen a database rule (`alsoWrittenBy`) only to make a side-effect write pass.**
   A database rule admits every caller of the database API, not one action
   (`authz-manifest.md`).

A system write keeps 3 rules:

1. Scope every query by `companyId`, because the system connection has no row rules.
2. Call `refuseUnlessOwned` before you write a row keyed on an id the caller sent.
3. Run multi-row writes in `ctx.transaction` on `asSystem.pg`.

Precedents:

| Case | Precedent |
|---|---|
| Side-effect write as the system | `postMemo` (`invoicing.server.ts`): `rowRule("memo", "Edit")`, `refuseUnlessOwned`, then `invokePosting`. `createIntercompanyTransaction` (`accounting.server.ts`): gate `accounting.intercompany` Create; it books in `ctx.company.id` and writes the journal on `asSystem.pg` in one transaction (the building block's `withTransaction`). |
| `ctx.can` for another page | `updateQualitySettings` (`settings.server.ts`) checks `resources.locations` Edit before it writes the location as the system. `addChangeNoticeAffectedItem` (`items.server.ts`) returns `ctx.refusal(itemCreateGate(type))` when it is not null. |
| Both pages in the gate | `escalateReturnOrderLine` (`sales.server.ts`) reads `returnLineEscalateGate` (`sales.returns` Edit + `quality.issues` Create). |

**Shared gate constants.** When a button and a function must agree, export the gate once
from `{module}.models.ts` as a literal, as `accountingActivationGate` is, so the MCP manifest
can read it. Current constants: `productionQuantityEditGate` (`production.models.ts`),
`returnLineEscalateGate` (`sales.models.ts`), `itemCreateGate(type)` (`items.models.ts`: an
item type's page at Create, read by the New Part option, a new supplier part, a new revision and
a new method version), `missingTimeReminderGate`
(`projects.models.ts`), `bulkPermissionsGate` (`users.models.ts`, the Employees bulk permission edits). The MES gates live beside the postings in `packages/api/src/postings.ts`.

## Building blocks: `{module}.service.ts`

The rest of this file is about the building blocks an operation calls.

## The function shape

Every service function takes the **client as its first argument** and **returns the raw
supabase `{ data, error }`** — it does **not** throw, and it does **not** unwrap `data`.
The route handler inspects `error`.

```typescript
import type { Database } from "@carbon/database";
import type { SupabaseClient } from "@supabase/supabase-js";
import { sanitize } from "~/utils/supabase"; // re-exports @carbon/utils

// Get one — real: getCustomer in sales.service.ts
export async function getCustomer(client: SupabaseClient<Database>, id: string) {
  return client.from("customer").select("*").eq("id", id).single();
}
```

- `.single()` when exactly one row is expected; `.maybeSingle()` when zero-or-one
  (e.g. `getOpenClockEntry` in `apps/mes/app/services/people.service.ts`).
- No `try/catch`, no `if (error) throw` — return the response object untouched.

## Lists: `companyId` + `setGenericQueryFilters`

List functions take `companyId` explicitly and a `GenericQueryFilters` arg, run
`setGenericQueryFilters(query, args, [defaultSort])` (`~/utils/query`) for
search/sort/pagination, and select with `{ count: "exact" }`. **Always** scope by
`companyId` — defense in depth even though RLS enforces it too.

```typescript
import type { GenericQueryFilters } from "~/utils/query";
import { setGenericQueryFilters } from "~/utils/query";

// real: getCustomers in sales.service.ts
export async function getCustomers(
  client: SupabaseClient<Database>,
  companyId: string,
  args: GenericQueryFilters & { search: string | null }
) {
  let query = client
    .from("customers")
    .select("*", { count: "exact" })
    .eq("companyId", companyId);

  if (args.search) {
    query = query.ilike("name", `%${args.search}%`);
  }

  query = setGenericQueryFilters(query, args, [{ column: "name", ascending: true }]);
  return query;
}
```

Searching several columns at once is `query.or(searchFilter(["name", "readableId"], args.search))`
(`@carbon/utils`), never a template literal: `.or()` parses the text as filter
syntax, so a comma in a search ended the filter and the request failed. The
`no-raw-or-search` check (`@carbon/checks`) fails the template form.

For an unpaginated full list (e.g. a select dropdown), use
`fetchAllFromTable(client, table, columns, qb)` from `@carbon/database`, which pages
through large result sets (`getCustomersList` in `sales.service.ts`).

## Upsert: the primary mutation

The canonical write helper is `upsert{Thing}`, branching internally between insert and
update. Two branch styles are both in use:

**By presence of an audit field** (real: `upsertCustomer` in `sales.service.ts`) — the
arg is a discriminated union, `createdBy` ⇒ insert, `updatedBy` ⇒ update:

```typescript
export async function upsertCustomer(
  client: SupabaseClient<Database>,
  customer:
    | (Omit<z.infer<typeof customerValidator>, "id"> & {
        companyId: string;
        createdBy: string;
      })
    | (Omit<z.infer<typeof customerValidator>, "id"> & {
        id: string;
        updatedBy: string;
      })
) {
  if ("createdBy" in customer) {
    return client.from("customer").insert([customer]).select("id, name").single();
  }
  return client
    .from("customer")
    .update({ ...sanitize(customer), updatedAt: today(getLocalTimeZone()).toString() })
    .eq("id", customer.id)
    .select("id")
    .single();
}
```

**By presence of `id`** (`if (data.id) { update } else { insert }`) is the other common
form. Supabase's native `.upsert(...)` is also used in places — all three are valid.

Notes that match real code:
- Use `.select("id")` (or `"id, name"`) + `.single()` after insert/update to return the
  written row.
- Wrap update payloads in `sanitize(...)` to strip `undefined`/empty values before
  sending (`upsertCustomer`, and the MES `clockOut`/`updateTimeCardEntry`).
- Pure `insert{Thing}` functions exist where there's never an update path (e.g.
  `insertCustomerContact`, `insertManualInventoryAdjustment`).

## Delete

```typescript
// real: deleteCustomer in sales.service.ts
export async function deleteCustomer(
  client: SupabaseClient<Database>,
  customerId: string
) {
  return client.from("customer").delete().eq("id", customerId);
}
```

## Multi-row transactions: Kysely

For multi-row/multi-table writes where partial failure is a bug, the function takes a
`Kysely<KyselyDatabase>` instead of a supabase client and runs `db.transaction().execute`.
Kysely **bypasses RLS** and **throws on rollback** (the route try/catches it). See
[database-patterns.md](database-patterns.md#transactions-kysely) for client wiring.

```typescript
import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { updateSortOrder } from "../shared/sort-order";

// real: updateQuoteLineOrder in sales.service.ts
export async function updateQuoteLineOrder(
  db: Kysely<KyselyDatabase>,
  companyId: string,
  userId: string,
  quoteId: string,
  updates: { id: string; sortOrder: number }[]
) {
  return updateSortOrder(db, {
    table: "quoteLine",
    column: "sortOrder",
    companyId,
    userId,
    parent: { column: "quoteId", id: quoteId },
    updates
  });
}
```

Because Kysely bypasses RLS, a Kysely service **always** scopes by `companyId` — and by the
parent document id when the row ids come from the request — in the SQL itself. Never a per-row
query in a loop: `updateSortOrder` (`modules/shared/sort-order.ts`) is one
`UPDATE … FROM (VALUES …)` that throws, rolling back, if any id falls outside that scope. The
operation passes `ctx.company.id` and `ctx.auditUserId`, never values from its input.

A single write is already atomic — don't reach for a transaction.

**Never construct the Kysely client (or a `pg` pool) inside the service.** The service
takes `db: Kysely<KyselyDatabase>` as an argument and nothing more. Inside an operation that
handle is `ctx.asSystem.pg` (or the `tx` of `ctx.transaction`). Enforced by the
`no-db-client-in-service` conformance check (`@carbon/checks`).

## Calling out to other helpers

- **Sequence numbers**: `getNextSequence(client, table, companyId)`
  (`~/modules/settings/settings.service`) calls the `get_next_sequence` RPC and returns `{ data, error }`
  like any other service call — await and check `error` before using `data`. Note the arg
  order: `(client, table, companyId)`.
  A caller-supplied number (custom ID, API, MCP) needs no counter code: the
  `sync_advance_document_sequence` interceptor moves the sequence past any number saved
  in its format.
- **RPCs**: heavy/aggregate logic is `client.rpc("fn_name", { ... })`; the function is
  defined in a migration. See database-patterns.md.

## Naming conventions

| Operation | Name | First arg |
|-----------|------|-----------|
| Get one | `getCustomer(client, id)` | client |
| Get paginated list | `getCustomers(client, companyId, args)` | client |
| Get full (unpaginated) list | `getCustomersList(client, companyId)` | client |
| Create-or-update | `upsertCustomer(client, data)` | client |
| Insert-only | `insertCustomerContact(client, data)` | client |
| Delete | `deleteCustomer(client, id)` | client |
| Multi-row / reorder | `updateQuoteLineOrder(db, companyId, userId, quoteId, updates)` | `Kysely<KyselyDatabase>` |

## Checklist

- [ ] In the right place: an operation in `{module}.server.ts`, a building block in `{module}.service.ts`, MES `services/*.service.ts`.
- [ ] First arg is `client: SupabaseClient<Database>` (or `db: Kysely<KyselyDatabase>` for transactions).
- [ ] Returns the raw `{ data, error }` — does **not** throw, does **not** unwrap.
- [ ] List queries scope `.eq("companyId", companyId)` and run `setGenericQueryFilters`.
- [ ] `.select(...)` + `.single()`/`.maybeSingle()` after insert/update to return the row.
- [ ] Update payloads wrapped in `sanitize(...)`.
- [ ] Multi-row writes use a Kysely transaction (`db.transaction().execute`).

<!-- UNVERIFIED: exact set of tables wired into get_next_sequence (e.g. "salesOrder") not re-enumerated here — pass the live table/sequence name the caller uses. -->

---
paths:
  - "packages/database/src/authz/**"
  - "packages/database/src/access/registry.ts"
  - "packages/database/src/access/pages/**"
  - "packages/database/src/event-system/**"
  - "packages/database/supabase/migrations/**"
  - "e2e/database/sql/authz-*.test.sql"
  - "e2e/database/sql/item-child-write-policies.test.sql"
  - "ci/checks/src/conformance/authz/**"
  - "ci/checks/src/sources/managed-functions.ts"
  - "packages/dev/src/services/migrations.ts"
---

# Authz manifest: RLS policies and helpers

Every RLS policy on a `public` table, and every RLS/auth helper function, are authored in
`packages/database/src/authz/` and nowhere else. Migrations create tables; they never write
`CREATE POLICY` / `ALTER POLICY` on a public table or define a managed helper
(`no-authz-ddl-in-migrations` in `@carbon/checks` fails them, from `20260927000000` on).
`storage.objects` (bucket) policies are not in the manifest and stay in migrations.

One table outside `public` is in the manifest: **`realtime.messages`**, the policies that
decide who may join a private Realtime broadcast topic (`company:<companyId>:<table>`,
`user:<userId>:<table>`). Its key is `"realtime.messages"` and its rule is built with
`external()`. A key with a dot is `<schema>.<table>` (`locate()` in `rules.ts`); sync, the
migration generator and `no-authz-ddl-in-migrations` all read the schema from it. Supabase
owns that table and its RLS switch, so sync and the generated migration never run
`ENABLE ROW LEVEL SECURITY` on it — sync fails instead if the switch is off. To add another
external table, extend `ExternalTable` in `rules.ts` and `MANIFEST_SCHEMAS` in the check.

The same machinery owns the event system's 46 functions, its 86 table handlers and the event triggers — see
[Event-system functions](#event-system-functions) below.

| File | What it is |
|---|---|
| `manifest.ts` | one rule per public table, typed by table name (`satisfies Manifest`) |
| `rules.ts` | the pieces and builders; `render()` compiles a rule to `CREATE POLICY` SQL with Kysely |
| `helpers/<name>.sql` | one `CREATE OR REPLACE FUNCTION public.<name>` per file (validated with Postgres's parser) |
| `registry-sql.ts` | renders `helpers/util.module_pages.sql` and `helpers/util.page_max_level.sql` from the access registry, and `helpers/util.action_levels.sql` from `access/levels.ts` |
| `../event-system/functions/<name>.sql` | the event system's functions, same format; `util.<name>.sql` for one in the `util` schema |
| `sync.ts` | `authz sync` / `check`: make a database match, in one transaction |
| `migration.ts` | `authz migration`: ship changes to databases that do not sync; `unshipped()` |
| `baseline.json` | what production had when the manifest took over — written once, never regenerated |

## Writing a rule

```ts
storageUnit: company(),                              // the four standard policies
pickingListLineTrackedEntity: parent("pickingListLine", "pickingListLineId"),
maintenanceDispatchItemTrackedEntity: company({ read: "employee", create: "employee" }),
userToCompany: company({ read: "employee", create: false, update: false }),   // no API writes
supplierProcess: company({ create: anyOf("update", "purchasing.suppliers_update") }),
note: policies({
  select: inCompany("companyId", "employee"),
  update: { using: owner("createdBy"), check: and(owner("createdBy"), inCompany("companyId", "employee")) }
}),
```

A rule never names a module. The registry (`@carbon/database/access`, `placeOf`) decides
which page owns a table, so a rule names only what differs from the default.

- An actor is a bare action (`"view"`, `"create"`, `"update"`, `"delete"`: the key of the page
  that owns the table), a page key (`purchasing.suppliers_create`, written as is),
  `"employee"` (an employee, or an API key holding a grant on a module with pages:
  `util.request_api_key`, as `admits`), `"member"`, `anyOf(...)`, `anyPageOf(...modules)` (View on any page of those
  modules), a predicate, or `false` (denied).
- `company(overrides)` — each action needs the owner's: read `"view"`, writes
  `"create"`/`"update"`/`"delete"`. Override an action that differs (`read: "employee"` for a
  table every employee reads). `where` narrows a write (`journal` edits only Draft/Posted rows).
- `group(overrides)` — group-shared rows by `companyGroupId`; a group table sits on one page.
- `parent(table, fk)` — the four policies through the FK; each action is the parent table's.
- Pieces for `policies({...})`: `inCompany`, `inGroup`, `viaParent`, `exists` (optionally
  `sameCompany`), `through`, `throughIndexed`, `member`, `owner`, `portal.customer/supplier`,
  `authenticated`, `apiKey`, `isNull`/`isNotNull`, `where<"table">(eb => …)`, `or`, `and`.
- Each piece is compiled against the row it guards (`Row`: the registry table and the name
  SQL gives it). `exists(parent, fk, who)` resolves a bare action against the parent table and
  starts the parent's path at the parent row (`p`); `through` against its link table;
  `viaParent`, whose parent row is not in the query, against the guarded table.
- `authenticated` never admits an API key: its request runs as `anon` with no
  `auth.uid()`. `apiKey` is a valid, unexpired key of any company that holds a grant
  (`util.request_api_key`). Reference data with no company that the API reads
  (`attributeDataType`, `country`, `currencyCode`, `customFieldTable`, `exchangeRate`,
  `industry`, `integration`, `period`, `webhookTable`) uses `referenceData` =
  `or(authenticated, apiKey)` in the manifest. `config`, `plan`, `scriptRun` and
  `ssoReservedDomain` stay `authenticated` only: no API read needs them.
- `through` renders `col IN (SELECT …)`; `throughIndexed` renders
  `col = ANY (COALESCE((SELECT array_agg(…) …), '{}'))`. Postgres evaluates the array once and
  can use the column's index for it, where an `IN` subquery branch of an `OR` forces a scan of
  every row. Use it on a large table whose other branch is index-friendly (`item`, `itemCost`
  portal branches).
- An UPDATE that can change `companyId` needs a `check` that pins the company — without it
  Postgres reuses USING, and an owner-only USING lets the author move the row to any company.
- `projectModule(column, action, { standard?, via? })` — a project row follows the owner's
  `action` (or `standard`, e.g. `"employee"` for reads) in its project's company. `column` names
  the row's project. `via: "projectElement"` reaches the project through an element (comments,
  labels). The manifest's `projectTable(column, via)` builds the four policies from it.
- `serviceOnly()` — RLS on, no policy: only the service role reaches it.
- `custom(reason, sql)` — last resort (3 today). The rendered SQL must parse to only
  `CREATE POLICY` on its own table.

## Page keys

`render()` turns a bare action into the keys of the page that owns the table:

- A write checks `<page>_<action>` (`inventory.receipts_update`), or any page the owner lists
  for the table in `alsoWrittenBy` (`inventory.shipments` → `shipmentLine`: `sales.salesOrders`).
  Another page that writes the table at the same action goes there, not in a per-command
  `anyOf` (`address`: `purchasing.suppliers`; `customerPartToItem`: `sales.customers`;
  `enforcementRuleWorkCenterAssignment`: `resources.workCenters`); a different action stays in the rule
  (`supplierProcess` create by `purchasing.suppliers_update`). `buildIndex` throws on an entry
  whose page does not own the table, or whose writer is no other page; `writersOf` reads it.
- A read admits View on any page of the owner's module, plus every page that lists the table
  in `readers` (a table in its page's `privateReads` admits that page instead of the module),
  in ONE call: `get_companies_with_module_view(ARRAY['<module>'], ARRAY[<reader
  keys>])`. The module's pages are resolved in SQL by `util.module_pages`, so a policy never
  lists them and adding a page changes no policy, only that helper.
- A shared table (`where` on several pages) gets one branch per page:
  `<column> = <value>` (or `<column> IS NOT NULL` when `where` has no value) AND that page's key.
- A child table (`children` of a shared table) writes through its parent with `EXISTS`. A
  child names one `via` column (`itemCost.itemId`) or a hop `path`
  (`methodMaterial` → `makeMethod` → `item`): one nested `EXISTS` per hop, each hop in the
  company of the one before.
- A child's read never goes through its parent: it is a read of each branch page's module (and
  its readers) in the row's company. The parent's SELECT reads the child (`item`'s portal
  branches read `supplierPart`), so a lookup back made Postgres refuse both as recursive.
  `rules.test.ts` fails on any cycle of SELECT policies.
- A child the parent's SELECT reads back (`ITEM_CHILDREN_READ_BACK` in `rules.ts`: `item` →
  `supplierPart`, `customerPartToItem`) cannot write through a subquery on the parent either:
  the subquery runs the parent's SELECT, which reads the child again, and every write is
  refused as infinite recursion. Its last hop reads the branch column through a SECURITY
  DEFINER lookup (`get_item_type`, the caller's companies only) instead. `rules.test.ts`
  fails on a write policy that reads a table whose SELECT reaches back to the written table;
  `e2e/database/sql/item-child-write-policies.test.sql` asks Postgres the same of every table.
- `rowRule` / `itemRule` take a child's path from the registry when `from` is a child of the
  shared table and no `path` is given.
- A bare action on a table no page owns throws: name a page key.

`util.access_level` resolves a page key: person page, person module, role page, role module,
key page, key module (the module is the text before the first dot), Admin is Full, and the
result is at most the page's `maxLevel` (`util.page_max_level`). Its TS twin is `levelOf`;
both pass `access/cases.json` (`e2e/database/sql/access-resolver.test.sql`). `registry.test.ts`
fails when a policy checks a key that is not a page id, a read names a module with no pages,
a page lists a reader in its own module, or a `where` spells a boolean as a string. A managed
function file or a hand-written migration names page keys too: `no-module-permission-key`
(`@carbon/checks`) fails a `<module>_<action>` token there (every migration not in the frozen
list `ci/checks/src/conformance/authz/module-key-migrations.json`, the migrations that existed
at the cutoff `20261110050010` — so a late-landing migration dated earlier is checked too);
portal keys (`get_customer_ids_with_customer_permission('parts_view')`, in the manifest
`portal.customer(column, "parts_view")`) are exempt. The portal helpers ignore their key today:
they return the caller's own `customerAccount` / `supplierAccount` parties in every company where
they are that party.

The registry helpers `util.module_pages` and `util.page_max_level` are rendered from the pages,
and `util.action_levels` (each action and the lowest level that holds it, the `ACTION_LEVEL`
map) from `access/levels.ts`, by `registry-sql.ts`: `authz sync` and `authz migration` rewrite
their files first, and `registry-helpers-fresh` (`@carbon/checks`) fails when a file is stale.
SQL that reads a `<page>_<action>` key (`get_companies_with_any_employee_permission`, the
legacy keys of `get_claims`) joins `util.action_levels()` instead of spelling the map.

## An action belongs to the page it is done on

The cross-page rule decides when a policy may change for an action that writes another
page's table. The full rule, its precedents and the shared gate constants are in
`conventions-services.md`.

1. **The action's own page gates it.** The service function's `permission` names that page.
2. **Creating a record that belongs to another page needs that page too.** The function
   checks it with `ctx.can`, or names both pages in its gate.
3. **Side-effect writes owned by another page do not need that page.** Journals, the
   inventory ledger, accounting figures and postings are written through the system
   connection after the action's own gate passes.
4. **Never widen `alsoWrittenBy` only to make a side-effect write pass.** A database rule
   admits every caller of the database API, not one action. So an `alsoWrittenBy` entry
   lets an API caller write the table with no service function in front of it.

A **plain mapping fix** is not widening. If a page already holds the sibling grants on a
table, completing the set is allowed. Examples: `supplierProcess` update by
`purchasing.suppliers_update` (create and delete already had it), and `customerPartToItem` in
the `readers` of `sales.customers` (the page already writes it).

## Pages read on themselves only: `privateReads` and `exactReads`

A page whose None must hide its records lists them in `privateReads` (`Page` in
`packages/database/src/access/registry.ts`): the table's RLS SELECT checks that page's key, not
the module, so the database API, the browser client and every route that reads through a
building block are exact too. `accounting.bankAccounts` (`supplierBankAccount`,
`customerBankAccount`), `people.timecards` (`timeCardEntry`, whose rule keeps the owner branch:
a person reads and writes their own entries) and `people.payrollTotals` (`payrollPeriodTotal`)
use it, as do the Settings secrets. A screen that reads these tables with another page reads
them as the system, scoped by `companyId` and the record (the timesheet approval page reads
the employee's clock-ins; the MES shell reads the pinned operator's open entry). Reports read
some as the system too: the Labor Distribution export sums clocked hours and gross wages, and
the R&D tax reports and the ICE export sum gross wages, each under its own gate.

The access grid's note under a page row comes from `pageReadNote`
(`apps/erp/app/modules/users/users.utils.ts`) and states only what RLS admits, never who
else sees the records (a company backup holds every row; reports sum them as the system). A
page with tables, every one `isPrivateRead`, gets "The database API reads these records only
with this page" (Timecards adds "and each person reads their own", its `owner` branch); an
`exactReads` page gets "The database API still reads these records with any page of the
module". Every other page gets none: Integrations (`companyIntegration` is module-wide) and
API Keys (`permission`) have only some private tables.

`exactReads: true` keeps only service-function reads exact: RLS, `readAccessOf(table)` and
`tableReadGate` ignore it, and the database still admits View on any page of the module. It is
on `accounting.journalEntries` alone. So a route or function that reads journal records
(`journal`, `journalLine`, the `journalLines` / `journalEntries` views, `journalLineDimension`,
`journalDimensionPivotLines`) under another page's gate shows them to a person with None on
Journal Entries. The `journal-reads-reviewed` check (`@carbon/checks`) fails every such read in
`apps/erp/app` and `packages/ee/src` whose function has no entry in
`ci/checks/src/conformance/authz/journal-reads.json`: gate it on Journal Entries, or add the
entry with the reason (`knownGap: true` when it does expose records, such as the period close
checklist, which lists Draft journal numbers to Accounting Periods View). A function that also
writes journal records (a posting or a void), or locks them (`forUpdate` / `forNoKeyUpdate`) to
write them, needs no entry: its reads serve the write. The
check keys on the function that holds the read, so an entry's reason names the gate of each
caller.

`readsOnItsOwnPage(page)` (`registry.ts`) is true for a page with either flag. `widenReads`
leaves any gate that names such a page as written, in a list or an `anyOf` too: a sibling
entry widened to its module would open what the page's None hides. `readPages` is only the
widening of the other pages. Covered by `e2e/database/sql/permission-foundations.test.sql`
(RLS), `e2e/database/platform/exact-reads.test.ts` (service gates) and `registry.test.ts`.

## Shipping a change

1. Migration creates the table (no policies).
2. Add its rule to `manifest.ts` (or edit a rule / helper file).
3. `pnpm db:migrate` — `crbn migrate` (and `crbn up` / `crbn restore`) run `authz sync` last, so
   the local database gets the rule. A public table with no rule fails the sync.
4. `pnpm --filter @carbon/database authz migration <name>` — writes a generated migration with
   every rule and helper production does not have yet. Production does NOT run sync (CI is
   not wired: a Postgres connection is only guaranteed for some workspaces), so this migration
   is the only way the change deploys.

`migration.test.ts` (runs in CI, no database) fails until step 4 is done: every table's latest
generated block, or else its `baseline.json` hash, must equal what the manifest renders now —
so a new table cannot deploy without policies and an edited rule cannot silently not deploy.
It also refuses a generated file containing anything `authz migration` does not write, so the
header exemption cannot be borrowed by a hand-written file. Never edit a generated migration
or `baseline.json` by hand.

## Event-system functions

`packages/database/src/event-system/functions/` holds one file per function for dispatch,
subscriptions, the queue wake-up, the audit log, the search index, embeddings and the
realtime broadcast triggers and the document-number pattern (46: 38 in `public`, 8 in `util`). They are loaded, synced, shipped and guarded exactly like the
RLS helpers — `loadHelpers()` reads both directories, and a `Helper` carries its `schema`.

- **File name is the function**: `dispatch_event_batch.sql` defines
  `public.dispatch_event_batch`; `util.wake_event_queue.sql` defines
  `util.wake_event_queue`. A file whose function is in another schema, or named
  differently, fails `validateHelper`. Everywhere a helper is reported (sync output,
  `unshipped()`, the generated migration's name list) it is `name` or `schema.name`.
- **Changing one**: edit the file, `pnpm db:migrate` (syncs it locally), then
  `authz migration <name>`. Never fork the definition into a hand-written migration —
  that is how `create_audit_log_table` came to run `CREATE TRIGGER` on every audit write
  and how `dispatch_event_batch` lost its composite-key pairing once.
- **Cutoff**: `no-authz-ddl-in-migrations` checks these from `20261002114954` (the
  takeover migration, `EVENT_SYSTEM_SINCE`), the RLS helpers from `20260927000000`. Each
  directory has its own cutoff in `MANAGED_FUNCTION_SETS`.
- **Not in `baseline.json`**: the takeover migration ships all 39, so every one has a
  generated block for `unshipped()` to compare against.
- **Signature changes and new functions** still need a hand-written migration for the
  `DROP FUNCTION` (sync refuses a file that would create an overload); the new definition
  goes in the file.
- **Table handlers are managed too**: `../event-system/handlers/<name>.sql` holds every
  function a table attaches — the 87 interceptors (`sync_*`, `prevent_*`, `set_shelf_life_*`,
  `storage_unit_*`, `check_*`, `unit_of_measure_enforce_unique_code`) and the 5 statement handlers (`apply_item_stock_quantities`,
  `check_inspection_hold`, `queue_kanban_level_checks`, `queue_model_pipeline`,
  `queue_pmi_inspection_plans`). Same format,
  same sync, same shipping; checked from `20261004194527` (`ATTACHMENTS_SINCE`). A new
  interceptor is a new file there, never a function in a migration.
- **Not managed**: `util.send_inngest_event` and `public.set_inngest_event_url`
  (`20261002170250`).
- **Retired**: `util.anon_key`, `util.invoke_edge_function` and `util.process_embeddings`
  (`RETIRED_HELPERS`, dropped by `20261002170619`) — Postgres no longer calls an edge
  function; `util.sweep_embedding_queue` replaced the last.

## Event triggers (attachments)

Which functions run on which table is declared in ONE place,
`packages/database/src/event-system/attachments.ts`, typed by table name:

```ts
customer: {
  before: ["sync_update_customer_type_group"],
  after: ["sync_create_customer_entries", "sync_create_customer_org_group"],
  events: true,
  statement: ["broadcast_table_changes"]
},
```

- `before` / `after` — interceptors, in order, run per row inside the writing transaction.
- `events` — changes are queued for the event system (`dispatch_event_batch`).
- `statement` — handlers run once per statement (`attach_statement_handler`).

A migration never calls `attach_event_trigger`, `attach_statement_handler` or
`set_event_triggers` (`no-authz-ddl-in-migrations` rejects it from `20261004194527`). Each of
those replaces a table's WHOLE list, so a call that left a function out silently detached
it. The `clobbers` check used to watch for that; it now covers views and
functions only.

- **Sync**: `authz sync` compares each table's live triggers with its entry and calls
  `set_event_triggers(table, before, after, events, statement)` where they differ. A table
  with event triggers and no entry is detached. `set_event_triggers` itself returns
  without touching a table whose triggers are already as declared: creating a trigger
  locks the table against writes, and a migration restates every table.
- **Shipping**: `authz migration <name>` writes one `SELECT set_event_triggers(...)` per
  changed table, after the functions and policies, between `SET lock_timeout = '5s'`
  and `RESET lock_timeout`: behind a long transaction the migration fails and is run
  again, instead of queueing every writer of that table behind it. `unshipped()` compares each table's last
  shipped statement with what the manifest renders, and reports a table that was shipped
  and later removed (it is shipped again, detached). There is no baseline: the takeover
  migration `20261004194527_event-attachments.sql` ships all 141 tables.
- **Adding a table's triggers**: add its entry, `pnpm db:migrate` (syncs locally), then
  `authz migration <name>`.
- **Realtime lists are derived**: `REALTIME_TABLES`, `REALTIME_REFERENCE_TABLES` and
  `REALTIME_USER_TABLES` (`packages/database/src/realtime-tables.ts`) are the tables whose
  entry attaches `broadcast_table_changes`, `broadcast_reference_changes` or
  `broadcast_user_changes`. Making a table realtime is adding that handler to its entry.
- Pinned by `event-system/attachments-sync.test.ts`: against a database, the live triggers
  equal the manifest, and re-applying every entry recreates each trigger byte for byte.

## Commands

```bash
pnpm --filter @carbon/database authz check            # what sync would change (exit 3 = drift)
pnpm --filter @carbon/database authz sync             # make the local database match
pnpm --filter @carbon/database authz migration <name> # ship unshipped rules/helpers
pnpm --filter @carbon/database authz migration <name> --tables=a,b  # also re-ship these tables
pnpm --filter @carbon/database exec vitest run src/authz
```

Behaviour tests (run against a local database, each rolls back):
`e2e/database/sql/authz-pieces.test.sql` (one case per piece),
`authz-fixes.test.sql`, `journal-update-tenant-check.test.sql`,
`item-child-write-policies.test.sql` (no policy recurses; item children by item type).

A table still on its `baseline.json` hash keeps the policy TEXT production had at takeover.
The meaning equals its rule; the wording may not — production's `agentThread` policies called
`auth.uid()` bare, which Postgres re-evaluates per row, while the manifest renders
`(SELECT auth.uid())`. `--tables` re-lands a named table's rule as rendered
(`20261003223948_rls-caller-lookup-once.sql`).

## Gotchas

- Moving a table to a page of another module takes access from every grant on the old
  module. Never give the old module's holders a grant on the new page: a read admits View on
  ANY page of the owner's module, so that grant reads every table of the new module (a
  Resources role given `people.attributes` read `payrollPeriodTotal`). List the table in the
  new page's `alsoWrittenBy` with a page of the old module, and when its read is restricted,
  list it in that page's `readers`. A rule that checks the table through another table
  (`userAttribute` through its category, which every employee reads and so cannot list a
  reader) names the old page in the rule (`anyOf("view", "resources.abilities_view")`).
  `moved-tables-covered` (`@carbon/checks`) compares each table's owner modules with the
  modules its policies checked on main (`base-table-modules.json`, frozen) and fails when the
  live policies (the last migration that sets them) no longer let an old module write or read
  it. A screen the old module opened keeps a gate that accepts
  both pages (`storageTypesGate`, `accountingActivationGate`: `anyOf([page, ...writersOf(table)])`).
- Printing had no pages, so `20261110050005` renamed its rows to `settings.printing` in
  place, and `20261111050002` gives a person their role's level there (their own Settings
  grant would beat it). A Settings page reads every Settings table, so the tables that hold
  secrets are in their page's `privateReads` (`apiKey`, `apiKeyRateLimit`, `webhook`,
  `integrationConnection`): their SELECT checks that page's key, not the module.
- Helpers are applied callee first (`calleesFirst` in `helpers.ts`): Postgres checks a
  SQL-language body at creation, so a generated migration or a sync on a database without the
  callee would fail. A SQL helper on the hot path (`util.access_level`) stays inlinable: a
  helper it calls has no SET, no SECURITY DEFINER, no subquery, and no runtime cast
  (`util.page_max_level` uses constant enum arms).

- A filtered `UPDATE … WHERE` also checks the new row against the SELECT policy, so a test of
  a missing WITH CHECK passes vacuously; test with an unfiltered UPDATE or `pg_temp.allows`.
- Policy subqueries run under the caller's RLS: an `exists` over a table the caller cannot
  read is always false.
- `viaParent` calls `get_company_id_from_foreign_key` once per row. A child whose own
  `companyId` a composite key to its parent pins reads with `inCompany("companyId", …)`
  instead, which uses the `companyId` index (`customerLocation`, `supplierLocation`). This
  matters most where another policy reads the child, as the `address` invoice branch does.
- `REVOKE EXECUTE` segfaults this image; `get_company_id_from_foreign_key` refuses a direct
  `/rpc/` call by checking `request.path` instead.
- Retiring a helper is not automated. Move every caller (manifest rules via `authz
  migration`; storage policies and function bodies in a hand-written migration), delete its
  `helpers/<name>.sql`, map it in `RETIRED_HELPERS` (`helpers.ts`) to the generated migration
  that last defined it (only that file may still define it), and `DROP FUNCTION` it in a migration AFTER the one that
  moved the callers, without CASCADE so a missed dependent fails loudly. Done this way for
  `has_role`, `has_company_permission`, `get_companies_with_permission`,
  `get_permission_companies` (`20260927224243` + `20260927224314`), and for
  `has_any_company_permission` (no generated migration ever defined it, so no
  `RETIRED_HELPERS` entry) with the unmanaged `get_my_permission`
  (`20261111050001_drop-dead-permission-helpers.sql`). `authz-fixes.test.sql` asserts all
  of them stay gone.

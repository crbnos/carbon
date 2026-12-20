# Permission Foundations

> Status: Implemented
> Author: Claude (permission foundations PR)
> Date: 2026-11-30
> Branch: `fix/permission-foundations` (one PR)
> Research: four code research notes (A, B, CD and E) informed the decisions. They were working files and are not kept; each decision states its evidence.
> Amends: `.ai/specs/implemented/2026-10-18-page-level-permissions.md` (see "What this amends")

## TL;DR

- A refusal now says what is missing: "You need Accounting › Journal Entries: Create", and a refused link stays on screen.
- An action belongs to the page it is done on; other pages' side-effect rows are written as the system, never by widening database rules.
- Four sensitive pages (journal entries, bank accounts, timecards, payroll totals) stop leaking records through the API, MCP and search. The database itself checks three of them; journal entries keep a module-wide database read.
- Role changes reach people again: bulk edit saves per page, operators' mistaken "None" rows go, and the role page shows who has their own settings.
- Saving access gets safety rules: Admin is read-only, the last admin stays, nobody locks themselves out, and a stale screen cannot overwrite a newer save.
- The shop floor acts as the pinned-in operator and checks that operator's page access, live as soon as this PR deploys.

## Overview diagram

```mermaid
flowchart TD
    A["Action on page P"] --> G{"Gate of P passes?"}
    G -- no --> R["Refuse: needsAccess names the page and level"]:::new
    G -- yes --> Q{"Does it write another page's table?"}
    Q -- "no" --> W["Write as the caller"]
    Q -- "creates the other page's record" --> C{"ctx.can on that page?"}:::new
    C -- no --> R
    C -- yes --> W
    Q -- "side effect: journal, ledger, posting" --> S["Write as the system, inside the gated function"]:::hot
    classDef hot stroke-width:3px
    classDef new stroke-dasharray:4 3
```

## Problem

The page-level permissions switch (`.ai/specs/implemented/2026-10-18-page-level-permissions.md`) left 33 open tickets (ENG-330 to ENG-364). The agreed foundation plan sorts them into groups. Each group has one root cause:

| Group | What goes wrong | Root cause |
|---|---|---|
| A | The app offers an action, then refuses it with "You do not have permission to do this". | The screen, the server and the database decide access on their own. A save also writes another page's table that nobody gave the first page. The refusal never names the page. |
| H | A refused link sends the user to Home with "Access Denied". The link is lost. | `authorize` always redirects to `/x` (`packages/auth/src/services/auth.server.ts`). |
| B | "None" on Journal Entries does not stop an API or MCP tool, or search, from listing journal entries. | `defineServiceFn` widens every one-page View gate to the whole module (`packages/api/src/service-fn.server.ts`). Search uses the table's read rule. |
| C | An admin raises a role, and most people on it get nothing. Shop-floor operators are locked out. | The switch-over and Bulk Edit save own settings for a whole module, which beat every page of the role. |
| D | An admin can edit the Admin role, remove the last admin, lock themselves out, or overwrite another admin's save. | `writeAccessGrants` deletes and re-inserts with no checks, no lock and no version. |
| E | A pinned-in operator reads and writes as the terminal's account. Most shop-floor actions check no page. | `authorize` returns the terminal's client but the operator's claims (`auth.server.ts`). MES posts as the system. |

Example: a production planner holds Production › Jobs: Edit. They edit a production quantity and save. The server refuses, because the gate also asks for Accounting › Reporting (`apps/erp/app/modules/production/production.server.ts`). The message does not say so.

## Goals and Non-goals

### Goals

1. One written rule for cross-page writes, applied to the known cases.
2. Every refusal names the page and the level the author's gate asked for.
3. The record tools of four sensitive pages, and search, check the exact page.
4. A role change reaches every member who has no own setting on that page, and the role page tells the admin who it does not reach.
5. Saving access is safe: Admin read-only, last admin kept, no self-lockout, no lost update, no save after a failed load.
6. Every company has exactly one Admin role, and the database refuses a role from another company.
7. The MES acts as the pinned-in operator and checks that operator's pages.

### Non-goals

These go to the per-ticket pass that follows this PR:

- ENG-344 (renamed pages break role saves), ENG-347 (rollback safety), ENG-348 (self-hosted upgrade order), ENG-349 (who gained access through Admin), ENG-352 (API keys outlive their creator), ENG-353 (cached claims after a failed write).
- Data locking for journal records. The `journal` tables keep a module-wide RLS read (see "Exact reads" below).
- Raw database access. An API key or a session token used straight against PostgREST still reads with module-wide RLS. This PR closes Carbon's own app, API, MCP and search doors only (review item 6). That was already true under the original design.
- A generic "every write with exactly its own gate" test harness (review item 2).
- Hiding MES buttons the operator cannot use. A refused MES action shows the reason.

### Ticket coverage

The ticket list is a coverage hint, not a per-ticket decision. The triage pass re-checks each ticket after this ships.

| Foundation | Tickets it covers |
|---|---|
| A | 334, 356, 357, 358, 359, 360, 361, 364. ENG-343 gets no foundation work here. |
| H | 363 |
| B | 342 (exact record tools, printing), 355, 362 |
| C | 331, 335, 336 (partly: the role page tells the truth, own settings still win), 341 (results through the bulk job) |
| D | 330, 337, 338, 339, 340, 345 (prerequisite). ENG-346 gets no foundation work here. |
| E | 350, 351, 354, and the console lockout trap (review item 11), which ships here |

## What this amends

The prior spec stays the source for the registry, levels, grants and gates. This spec changes these parts of it. The implementation PR adds a scope note at the top of the prior spec that points here.

| Prior spec part | Change |
|---|---|
| "Reads and writes" (`2026-10-18-page-level-permissions.md`) | Bank Accounts, Timecards and Payroll Totals read their tables in RLS on their own page only (`privateReads`). Journal Entries keeps a module-wide RLS read, and its service-function reads check that page only (`exactReads`, Foundation B). |
| "Postings" | Generalized into the cross-page rule (Foundation A). Postings are one case of a side-effect write. |
| "Route entry: `authorize`" | An ERP loader refusal is a 403 rendered in place, not a redirect (H). On a console terminal, `authorize` returns the operator's client, and a terminal with nobody pinned in is refused (E). |
| Design Decision "Admin employee type" | The Admin role is also read-only, refused by every grant writer, and exactly one per company (D). |
| UI Changes "Role grid" and "Person dialog" | The Admin role shows read-only. The role page shows "N people have their own settings" with "Reset all to role" (C, D). |
| Closest Sibling "Bulk overrides" | Bulk Edit writes page rows only (C). |
| Acceptance Criterion "gets Access Denied on the Receipts page" | The page renders a 403 in place that names Receipts (H). |
| Risk "A cached claim outlives a role edit" | Also covered by the deploy's flush of every cached claim (C). |

## Design

### Foundation A: one rule for cross-page writes, and refusals that name the page

#### The cross-page rule

> **An action belongs to the page it is done on.**
>
> 1. **The action's own page gates it.** The service function's `permission` names that page.
> 2. **Creating a record that belongs to another page needs that page too.** Examples: a part from a change notice, a quality issue from a return line. The service function checks it up front with `ctx.can`, or names both pages in its gate. The button reads the same shared gate constant.
> 3. **Side-effect writes owned by another page do not need that page.** Examples: journals, the inventory ledger, accounting figures, postings. After its own gate passes, the action writes them through the system connection (`ctx.asSystem` or a posting).
> 4. **Never widen a database rule (`alsoWrittenBy`) only to make a side-effect write pass.** A database rule admits every caller of the database API, not one action (review item 1, `packages/database/src/authz/manifest.ts`).

A system write keeps the rules that exist today (`.claude/rules/conventions-services.md`):

1. Scope every query by `companyId`, because the system connection has no row rules.
2. Call `refuseUnlessOwned` before writing a row keyed on an id the caller sent.
3. Run multi-row writes in `ctx.transaction` on `asSystem.pg`.

A **plain mapping fix** is not widening. If a page already holds the sibling grants on a table, completing the set is allowed (360, 334).

The PR writes this rule into `.claude/rules/authz-manifest.md` and `.claude/rules/conventions-services.md`. It names `postMemo` as the system-write precedent (`invoicing.server.ts`, `invoicing.service.ts`) and `updateQualitySettings` as the `ctx.can` precedent (`settings.server.ts`).

#### The known cases

| Ticket | Rule case | Change |
|---|---|---|
| 359 | Side effect | The route `x+/accounting+/intercompany.new.tsx` calls `api.accounting.createIntercompanyTransaction` instead of the building block. The building block takes `db`. The function (gate `accounting.intercompany` Create, `accounting.server.ts`) runs it in `ctx.transaction` on `asSystem.pg`. It takes the journal number with `getNextSequence(trx, …)` inside the same transaction (`packages/database/src/sequence.ts`), so a refused save takes no number. The source company is `ctx.company.id`. It is not an input. The input refuses the same account on both lines. Before writing, the function refuses the current company as the target, and reads the target company and both accounts with `intercompanyAccountClasses`. A target company or an account outside the group is a `NotFoundError`. `refuseUnlessOwned` cannot read the accounts, because they belong to the group. `journal`'s `alsoWrittenBy` does not change. |
| 356 | Side effect | `updateProductionQuantity` drops `accounting.reporting` (`production.server.ts`). Its gate becomes the shared constant `productionQuantityEditGate = { "production.jobs": "Edit" }`, and the menu at `ProductionQuantitiesTable.tsx` reads it. The function writes only `productionQuantity` today (`production.server.ts`, `production.service.ts`). Its before-trigger updates the job operation quantities (`event-system/attachments.ts`). It has no accounting-table write, so nothing moves to the system connection now. Any costing write added later follows rule 3. The doc comment's "needs accounting update" remark goes. |
| 357 | Creates another page's record | The gate stays `{ "sales.returns": "Edit", "quality.issues": "Create" }` (`sales.server.ts`), checked before any write. It becomes the shared constant `returnLineEscalateGate` in `sales.models.ts`. The Scrap and Rework options at `SalesReturnOrderExplorer.tsx` read it. The issue row is already written as the system (`sales.server.ts`). |
| 361 | Creates another page's record | When `newPart` is sent, `run` returns `ctx.lacks(itemPageGate(newPart.itemType, "Create"))` before any write (`items.server.ts`). `itemPageGate(type, level)` in `items.models.ts` reads `ITEM_TYPE_PAGES` (`packages/database/src/access/registry.ts`). `itemRule` (`items.service.ts`) resolves the same mapping for an existing item, but it takes an item id, and the new part has none yet. The New Part option of `AffectedItemForm.tsx` reads `itemPageGate("Part", "Create")`. |
| 358 | Own page | Save on a supplier part checks the picked item's type through `itemPageGate(type, level)`: Create for a new part, Edit for an edit (`SupplierPartForm.tsx`). The New Version menu (`MakeMethodTools.tsx`) and the new revision route read the same function. The server already checks the picked type (`createSupplierPart` gates on `itemRule`). The route stops passing `type="Part"` (`$supplierId.parts.new.tsx`). |
| 364 | Own page, gate too weak | `sendMissingTimeReminders` (`projects.server.ts`) takes the gate of its neighbour `updateTimesheetRequired`: `{ "projects.reports": "View", "people.employees": "Edit" }`. The shared constant `missingTimeReminderGate` lives in `projects.models.ts`. The Remind button (`reports.missing-time.tsx`) reads it. Report viewers without People › Employees: Edit lose the button. |
| 360 | Plain mapping fix | `supplierProcess` gets `update: anyOf("update", "purchasing.suppliers_update")` (`manifest.ts`). Create and delete already have it. |
| 334 | Plain mapping fix | `sales.customers` lists `customerPartToItem` in `readers` (`pages/sales.ts`). The page already writes it (`pages/parts.ts`). |

Each shared gate constant is an exported literal, as `accountingActivationGate` is (`accounting.models.ts`), so the MCP manifest can read it. The PR adds constants only for these cases, not for every action.

#### The refusal reason `needsAccess`

1. The reason `needsAccess` holds the pages the caller needs as data: `{ pages: [{ page, level }], match: "all" | "any" }` (`NeedsAccessReason`, `packages/database/src/access/needs-access.ts`). With `match: "any"`, any one page is enough.
2. One rule builds it for the service-function gate and the route gate: `refusalReason(gate, actor, companyId)`, in the same file.
3. The browser text is "You need {Module} › {Page}: {Level word}". `needsAccessList` joins several pages with "and" or "or". If the levels differ, it names a level per page. `reasonText` (`packages/database/src/database-error.ts`) and `ErrorReason` (`packages/react/src/ErrorReason.tsx`) both read it.
4. Labels come from `pageById` and `MODULES` (`registry.ts`). They stay untranslated registry English, as the access grid shows them today (`AccessGrid.ee.tsx`). Translating registry labels is separate i18n work.
5. Level words are the admin screen's words: View, Create, Update, Delete (`LEVEL_ACTION`, `packages/database/src/access/levels.ts`). `useLevelWord` moves from `AccessGrid.ee.tsx` into `@carbon/react`.

**Service functions.**

1. `defineServiceFn` keeps `definition.permission` beside `readGate(definition.permission)` (`service-fn.server.ts`).
2. `forbidden` takes the reason that `refusalReason` builds from the gate the author wrote, not the widened one.
3. For a widened one-page View gate, the reason names the page the author asked for.
4. For a row rule, it names the row's case pages. For `"system"`, it keeps the plain sentence.
5. `forbidden` puts the reason in `detail`. `toResult`, `respond` and `refusalDetail` then carry it with no other change (`service-fn.server.ts`, `packages/api/src/carbon.server.ts`).
6. `ctx.lacks(gate)` returns the refusal: null when `ctx.can(gate)` passes, else the `ForbiddenError` with the reason for that gate. A function returns it and never throws it. The `ctx.can` sites this PR adds or touches use it (361). The other `ctx.can` sites and hand-written forbidden refusals keep their sentence until the triage pass.

**Database refusals (RLS `42501`).** A `42501` is the plain `forbidden` error (`packages/database/src/database-error.ts`). The function logs it at `warning`, as it logs every refusal the caller caused (`logLevel`, `service-fn.server.ts`). Postgres words an INSERT's and an UPDATE's refusal alike, so the action and the level are unknown. A page name there would be a guess.

**`requireAffected`.** It keeps one argument. No cross-page path in this PR writes through a client that RLS can skip, so none needs a `{ table, level }` target. The 300 existing callers keep their sentence ("…or it no longer exists"), which is still true.

#### Drift guard

The PR does not promise that drift "can't come back". It adds exactly these tests (review item 2):

| Case | Test, as the real caller role |
|---|---|
| 359 | A database test: a user holding only Intercompany Create cannot insert into `journal` through PostgREST. A unit test: the function writes as the system and takes the number inside its transaction. |
| 360 | A pgTAP test: a Suppliers: Edit user updates a `supplierProcess` row. |
| 334 | A pgTAP test: a Customers: Edit user reads a `customerPartToItem` row. |
| 361 | A service test: the function refuses with `needsAccess` for Parts: Create and passes with it. |
| 356, 357, 358, 364 | The button and the function import one constant, so they cannot disagree. A unit test pins each constant's value. |

The pgTAP tests copy `tests/integration/sql/item-child-write-policies.test.sql` (`act_as`, `SET LOCAL ROLE authenticated`, rollback).

### Foundation H: a refused link stays on screen

1. **ERP loader refusals (GET, HEAD).** `authorize` throws a plain-text `Response` with status 403 instead of the redirect. Its body is `reasonText(reason)` in English, as the route error copy is English by design (`packages/react/AGENTS.md`). The URL stays. A resource route (a `file+` PDF link) shows the same sentence, not JSON.
2. **The in-shell boundary.** `apps/erp/app/routes/x+/_layout.tsx` exports `RouteErrorBoundary`. That covers the nine `x+` folders with no layout boundary and the top-level `x+` routes. `routeErrorCopy` already shows `data.message` for a 4xx (`routeErrorCopy.ts`).
3. **Action refusals (POST).** They keep the flash, now with the `needsAccess` reason. If the POST came from a page of the app (`staysOnForm(request)`, `packages/auth/src/services/session-access.ts`: a same-origin `Referer`, whichever route the form or a dialog's fetcher posted to), the refusal redirects to the path and search of that page, so the user stays on it and the toast shows the reason. Otherwise it redirects home. `authorize` throws, and an action that throws anything but a redirect is replaced by the error boundary, so a route gate cannot return `{ formError }`. A service-function refusal can: `respond` returns `{ formError }` with the flash.
4. **The auth log.** Stop passing `{ myClaims, gate }` as the error to `error()`. That logged the user's claims (`packages/auth/src/utils/result.ts`). The auth log line keeps the gate only.
5. **MES.** MES has only the root boundary, a full-screen dark page (`apps/mes/app/root.tsx`). The ERP turns the in-place 403 on with `loadersRefuseInPlace: true` in its `registerCarbon` call (`apps/erp/app/modules/carbon.server.ts`). MES does not register it, so MES keeps today's redirect, now with the reason in the flash. The implementation reads what MES routes do with today's redirect before it touches MES.
6. **Console terminal account refused on `{}`.** It keeps the plain sentence, because a page name would be wrong there (`session-access.ts`).

### Foundation B: exact record tools, search, pickers and printing

#### `exactReads`

1. Add `exactReads?: true` to `Page` in the registry. Set it on `accounting.journalEntries` only. Bank Accounts, Timecards and Payroll Totals list their tables in `privateReads` instead, so RLS reads them on their own page (see Autonomous Decisions, "Which sensitive pages does the database itself check").
2. `readsOnItsOwnPage(page)` is true for a page with either flag. `widenReads` leaves any gate that names such a page as written. So `readGate` keeps a View gate on these pages exact.
3. `readAccessOf(table)` ignores `exactReads`. The RLS read of the journal tables does not change, and neither does `tableReadGate`.
4. The manifest generator needs no change. It already calls `readGate` and publishes `{ module, page }` (`scripts/lib/service-fn-metadata.ts`). The digest lines change from "one of …" to the page.
5. The MCP setup text at `api+/mcp+/lib/manifest.ts` says which tables the database reads on their own page, and that the record tools of Journal Entries check that page too.
6. The access grid note under a page row states only what RLS admits (`pageReadNote`, `users.utils.ts`).

Every View-gated function on these four pages is a record read or a write today, so the flags catch nothing by mistake. A later compute tool on these pages needs a two-page gate or `anyOf` to stay widened.

#### Callers the flag would break, and what they get

| Function | Change | Why |
|---|---|---|
| `getPeriodRunRelatedItems` (`accounting.server.ts`) | Gate on the run's page: `anyOf(["accounting.depreciation", "accounting.revenueRecognition", "accounting.leases"], "View")` | The run's Documents panel shows journal numbers and status, no amounts (`accounting.service.ts`). Both run loaders call `.then(dataOrThrow)` and would fail. |
| `getTimeCardEntries` (`people.server.ts`) | `{ "people.timecards": "View" }` | The person Timecard tab reads the entries only with Timecards View, and shows the `needsAccess` reason without it (`person+/$personId.timecard.tsx`). |
| `clockInPerson`, `clockOutPerson` (`people.server.ts`) | `people.timecards` View, now exact | Clocking someone in is a timecard action. RLS asks Create or Edit for another person's entry. That refusal is the plain `forbidden`, logged at `warning`, since RLS refuses by design. The person tab hides the clock buttons without Timecards. |
| `getOpenClockEntry` (`people.server.ts`) | `{ "people.timecards": "View" }` | Matches `getTimeCardEntries`. |
| `getAccountLedger`, `getDimensionPivotLines`, `getAccountingSyncTieOutCell` | Add `accounting.journalEntries: View` to each gate | They return journal lines. A two-page gate is not widened, so it is exact. The Sync Tie-Out cell screen (`sync-tieout.$cellId.tsx`) then needs both pages. The manifest publishes both pages as `allOf`. |

`getLeaseRelatedDocuments` returns journal ids and status with no amounts. It stays as it is.

#### Search

1. `searchScope` (`api+/search.server.ts`) gives the entity types and the record links the person may open. Each entity type has its record link prefixes, and an item has one per item page. `pageOfUrl` gives the page of each prefix. A prefix stays when the person holds View on that page.
2. The route calls `search_company_index_scoped`, which takes `p_link_patterns`, the kept prefixes as LIKE patterns. It filters rows by them before its limit of 20. So rows on a page the person cannot open never crowd out the rest (review C, R4).
3. The page comes from the link, never from a tag. The search index does not index an item of a type with no page (a Fixture, `search-config.ts`).
4. `search_company_index_scoped` is a new managed function, shipped by the generated authz migration. `search_company_index` keeps its signature and calls it with no patterns, for app versions from before it. A later change retires it. A signature change would need a hand-written `DROP FUNCTION`, which `no-authz-ddl-in-migrations` refuses.
5. `api+/search.test.ts` changes: employees follow `people.employees`, not Users; purchase orders and sales orders follow their own pages, not their readers.

#### Pickers

1. Add cross-module readers:

| Page | New readers |
|---|---|
| `invoicing.salesInvoices` | `customer`, `customerContact`, `customerLocation`, `paymentTerm`; customer-side `contact` and `address` rows only (manifest rule) |
| `invoicing.purchaseInvoices` | `supplier`, `supplierContact`, `supplierLocation`, `paymentTerm`; supplier-side `contact` and `address` rows only (manifest rule) |
| `invoicing.payments` | `customer`, `supplier` |
| `invoicing.creditMemos` | `customer` |
| `invoicing.supplierCredits` | `supplier` |
| `quality.issues` | `customer`, `supplier` |
| `inventory.receipts` | `supplier`, `customer` |
| `inventory.shipments` | `customer`, `supplier` |

2. The six lookup routes (`api+/sales.customer*.ts`, `api+/purchasing.supplier*.ts`) take no gate of their own, and the operation decides. Each lookup operation gates on the exact read rule of its table: `tableReadGate("customer")`, `("customerContact")`, `("customerLocation")`, `("supplier")`, `("supplierContact")`, `("supplierLocation")`. `widenReads` leaves that exact `anyOf` as written, so the gate admits only the pages RLS lets read the table.
3. `api+/accounting.payment-terms.ts` needs no change; the readers fix it.
4. Side effect, accepted: `readPages` is per page, so a page that reads `customer` also passes service functions gated on `sales.customers` View. RLS still returns only the tables it reads.

#### Printing

1. Both shells load the printers with the system connection: `getPrinterChoices(serviceRole, companyId)` (`packages/printing/src/service.ts`) in `apps/erp/app/routes/x+/_layout.tsx` and `apps/mes/app/routes/x+/_layout.tsx`. It returns only what picking a printer needs, never `printerUrl`.
2. A hand-written migration removes `printerRoutes` from `get_app_shell`. It forks from the newest definition, `20261110045731_user-module-submodule-order.sql`, and says so.
3. A label printer then needs only View on the source document's page, which `x+/print.tsx` already checks (`packages/printing/src/registry.ts`). Print jobs and label templates are written by the print task as the system.
4. `settings.printing` becomes "manage printers" only: the settings screens and their 9 Edit writes.
5. No own Printing module. The leak stays for a role that still holds `settings.printing`, which is now an admin page.
6. Printer names become readable to every employee of the company. The URLs stay on the Settings › Printing screens, because a URL can name an internal host or hold credentials.

### Foundation C: role changes reach people

#### Bulk edit writes page rows only

1. `bulkEditGrants` (`packages/ee/src/permission-grants.ts`) expands each chosen module row into one row per page, `pagesOf(moduleId)`. A module with no sub pages keeps its one row.
2. For each page row, `base` is the role's level alone. It drops the person's own setting on that page and on its module.
3. `update` sets `clampLevel(page, chosen)`. `add` sets the higher of today's effective level on that page and `clampLevel(page, chosen)`. So add never lowers a page (ENG-335).
4. A level equal to `base` stores nothing.
5. The person's module own setting is dropped for every module the bulk touched.
6. The grid's `setModule` takes the per-row branch in bulk mode (`AccessGrid.ee.tsx`). The server expansion stays the guarantee, because old clients and the API still send module rows.

**Behavior change (review item 10).** A module-wide own setting covered pages a later release adds. A per-page own setting does not. A page added later follows the role for that person.

#### Bulk reads its inputs inside the transaction

`bulkEditPeople` (`packages/ee/src/permissions.server.ts`) passes `change: { merge: (own, role, admin) => GrantInput[] }`. The write evaluates `merge` inside the transaction, after the subject lock, from the grants of the person and their role. A single-person save that commits in between is then not lost. Bulk sends no version.

#### Bulk reports what it did (ENG-341)

1. Both paths run through the `table-bulk-action` job. The selected-users path calls `startBackgroundBulkAction` with explicit `ids`, and `users.permissions` always takes the background path (`table-jobs.server.ts`).
2. `users.permissions.run` (`editPermissions`, `apps/erp/app/utils/user-bulk-actions.server.ts`) calls `bulkEditPeople` for the ids. Each person gets their own transaction. The per-user event fan-out goes.
3. It returns `done` (changed), `skipped` (no change, or refused with a reason) and `failed` (internal). `problemLines` names the refused people.
4. `writeAccessGrants` returns whether rows changed, from `grantChanges(before, after)` (`permissions.server.ts`).
5. The existing notify step reports the totals (`table-bulk-action.ts`).
6. This PR deletes the `carbon/update-permissions` event, its job and `updatePermissions`. Nothing sends the event.

#### Operators' mistaken "None" rows (ENG-331)

1. A migration deletes Console Operator person module rows at None with `convertedFrom = '{}'` (SQL in "Migrations"). On a conversion row, `'{}'` means level None.
2. Rows an admin saved since have `convertedFrom` NULL. The migration leaves them alone, because an admin edited that person. The deploy notes count them before deploy.
3. A migration cannot reach Redis, and neither can a one-off script. The `permission-cache-flush` job deletes every `permissions:*` key (`flushAllClaims`, `packages/auth/src/services/users.server.ts`). The deploy sends `PERMISSION_CACHE_FLUSH_EVENT` (`packages/lib/src/events.ts`) at 2 points. The feature guide is `packages/database/docs/permission-cache-flush.md`.
   1. After the migrations, the seed and the one-off scripts (`ci/src/migrations.ts`, self-host `deploy.sh migrate`).
   2. From the new ERP itself, right after its boot Inngest self-sync succeeds (`syncInngestThenFlush`, `apps/erp/app/utils/inngest-self-sync.server.ts`), on ECS and self-host. The event id is `permission-cache-flush:<CARBON_COMMIT_SHA>`, so all tasks of one build give one flush; with no commit set (self-host by default), every start flushes. The self-sync skips Vercel, so for a workspace without `aws` `ci/src/post-deploy.ts` sends it after its Inngest PUT succeeds.

   The second send covers this release. The migrations step is not ordered against the apps deploy, so its event can reach the old ERP. The old ERP has no `permission-cache-flush` function, and Inngest drops the event. The task that registered the function is the one that sends, so a CI PUT that reaches an old task (`sst deploy` does not wait for new tasks) cannot drop it. A send that fails only warns: cached claims expire within the hour. Every user rebuilds claims once on their next request after deploy.

#### "N people have their own settings" (ENG-336, user decision 7)

1. A new building block `readRoleOverrideCounts(db, companyId)` in `users.service.ts` counts, per role, the active members with any own setting. One query for all roles.
2. The role page shows "N people have their own settings" above the grid. The employee types table shows the count per role. Both read with `ACCESS_READER_GATE` (`permission-grants.ts`).
3. The count opens a list of those people. Each row links to that person's access editor.
4. One button, "Reset all to role", opens a confirm. On confirm it clears every member's own settings, all modules.
5. Reset runs as a bulk action through the same job. Each person is one `writeAccessGrants` with `set: []`, so the lock, the self-lockout guard, the cache clear and the audit apply. The audit reason is `role-reset`.
6. The role form copy at `EmployeeTypeForm.ee.tsx` becomes: "A change reaches everyone with this type on their next request, except N people with their own settings." The count links to the list (review item 5).

ENG-336 is partly fixed: an own setting still wins over the role on its page, by design.

### Foundation D: safe access saves

#### Prerequisite: exactly one Admin role per company (ENG-345, user decision 3)

The D guards need an Admin role in every company. A renamed admin role got no `systemType` in the backfill (`20260401000000_protect-console-operator-type.sql`).

1. For each company with no `employeeType` where `systemType = 'Admin'`, a migration creates a new role: name `Admin`, `protected = true`, `systemType = 'Admin'`. If the company has no "All Employees" group, the migration skips it. Such a company is a consolidation elimination entity or an onboarding that stopped part-way, and it has no people. The role's group trigger needs that group.
2. If `companyGroup.ownerId` is an active employee of that company, the migration moves that person onto the new role. An active employee here means `employee.active`, a `userToCompany` row with role `employee`, and `user.active`.
3. If the owner is not an active employee of that company, the company goes on the manual-fix list.
4. The old renamed role stays a normal role, with its grants and members.
5. An employee whose role belongs to another company moves to the role of the same name in their own company. The name match ignores case. The employee goes on the manual-fix list in 4 cases: no such role exists, the match is the Admin role, the match is a protected role, or the name matches more than one role. A migration must not create admins silently. A protected match is usually a renamed admin role, which keeps its full grants. A migration must not guess between two roles.
6. The manual-fix list is what the detection queries (a) and (b) in "Rollout and deploy notes" still return after the migration. No new table.
7. The migration prints how many Admin roles it created, how many owners it moved, and how many employees it moved to their own company's role (`RAISE NOTICE`). The deploy log keeps these counts. Each moved employee gains the grants of the role they land on.

**Database guard.** `employeeType`'s primary key is `id` alone (`20230123004339_employee-types.sql`), and the employee FK is on `id` alone.

1. Add `UNIQUE ("id", "companyId")` on `employeeType`. It holds, because `id` is already unique.
2. Add a composite FK `employee ("employeeTypeId", "companyId") → employeeType ("id", "companyId") ON DELETE RESTRICT`, created `NOT VALID`. It refuses every new or changed cross-company assignment and tolerates rows still on the manual-fix list. It has no `ON UPDATE CASCADE`: a role id never changes, and a change must fail rather than move people.
3. Add the index `employee ("employeeTypeId", "companyId")`.
4. The composite FK replaces the old single-column FK and keeps its name, `employee_employeeTypeId_fkey`. With two keys between the tables, every PostgREST embed without a `!` hint fails (`PGRST201`). The app version still serving during the deploy embeds `employeeType!employee_employeeTypeId_fkey`, and so can API-key clients. The kept name serves both.
5. The migration counts the rows on the manual-fix list and prints the count. If the count is 0, it validates the FK at once.
6. Otherwise the triage pass runs `VALIDATE CONSTRAINT` once the manual-fix list is empty. Until then, a delete of the other company's role of a listed row succeeds and leaves the row naming no role. That person already resolves to no role, so their access does not change.

#### Guards inside `writeAccessGrants`

Every guard throws a `@carbon/errors` error (`ForbiddenError`, `ConflictError`) inside `writeInTransaction`, so a refusal rolls back the move and the grants together. Cache clearing and audit stay after commit (`.claude/rules/concurrency.md` rule 4).

| Order | Guard | Where |
|---|---|---|
| 1 | ENG-340: on a plan without the entitlement, a person's `remove`, or a `set` whose rows are a subset of the old ones at the same level, skips `subjectEntitlement` | Inside the transaction, under the subject lock |
| 2 | Lock the subject row first. `lockSubjectRow` (`packages/ee/src/access-write-guards.server.ts`) reads with `.forNoKeyUpdate()` and selects `systemType` for a role | `lockSubject`, first inside the transaction, after `lockAdminsIfChanged` |
| 3 | Admin is read-only: a role subject with `systemType = 'Admin'` is refused, `set` and `remove` alike: "The Admin role always has full access. Create a new role instead." | After the lock |
| 4 | Stale screen: compare `expectedVersion` with the fingerprint computed under the lock. A mismatch throws `ConflictError` (409) | After the lock |
| 5 | Last active admin (below) | In the move, after `adminTypeChangeRefusal` |
| 6 | Self-lockout (below) | After `applyChange`, in the transaction |

`saveEmployeeType` refuses a rename of the Admin role. It checks the locked row's `systemType` before `subjectRow` writes the name. It also receives the actor: `writeEmployeeType` (`users.service.ts`) passes `ctx.actor`.

#### Last active admin (ENG-330, user decision 2)

1. A building block `lockActiveAdmins(tx, companyId)` lives in `@carbon/database/access-write`. Both `@carbon/ee` and `@carbon/auth` import `@carbon/database`, and `@carbon/auth` never imports `@carbon/ee`.
2. It locks the company's employee rows on the Admin role, ordered by `employee.id`, with `forNoKeyUpdate("employee")`. `lockAdminsIfChanged` calls it only when the write moves the person onto or off the Admin role.
3. Under the lock it returns the active ones: `employee.active = true`, a `userToCompany` row with role `employee`, and `user.active = true`.
4. A move off the Admin role is refused if it leaves 0: "This is the last active Admin. Make someone else an Admin first."
5. **Deactivation is guarded too.** `deactivateAs` (`packages/auth/src/services/users.server.ts`) runs the employee branch's five writes in one Kysely transaction. The writes are the `userPermission` update, the `userToCompany` delete, the `employee` update, the `permission` delete and the group `membership` delete. The transaction takes the Admin lock first. If the person is on the Admin role and would leave 0, it refuses with the same message. The customer and supplier branches stay as they are.
6. `deactivateUser(db, …)` takes its Kysely handle from its caller (`ctx.asSystem.pg` in the ERP).
7. Row locks, not an advisory lock: every writer that changes `employee.active` or `employeeTypeId` then waits on the same rows.
8. A two-connection database test proves it: two moves of the last two admins, and a move racing a deactivation. One wins and the other is refused. `ci/checks/guarded-code.json` registers `lockActiveAdmins`, `lockAdminsIfChanged` and the test (`tests/integration/users/last-admin-concurrency.ee.test.ts`).

#### Versioning (ENG-337)

1. The version is a short hash of what the screen showed. For a person: `employeeTypeId` plus own settings, sorted by module and page. For a role: `name` plus grants, sorted the same way.
2. The helper `accessVersion(rows, extra)` lives in `packages/database/src/access/write.ts`. It uses `fnv1a`, exported from `registry.ts`.
3. An empty set still hashes, so the version works with no rows (review item 9). A→B→A reads as unchanged, which is harmless.
4. Loaders `employees.$employeeId.tsx` and `employee-types.$employeeTypeId.tsx` return `version`. The forms send it in a hidden field. `employeeValidator` and `employeeTypeValidator` (`users.models.ts`) accept `version: z.string().optional()`.
5. `writeAccessGrants` takes `expectedVersion?: string`. API, MCP, invite, console provisioning and API keys keep working without it.
6. The refusal text is "Someone changed this since you opened it. Reload and try again."

No new column. `employeeType.updatedAt` is never set, and `employee` has no `updatedAt`.

#### Self-lockout (ENG-339)

1. The check runs when the write can touch the actor: the actor's own person, the actor's role, or a move of the actor.
2. It skips API keys and the system. A key's creator is not present to be warned.
3. Inside the transaction, after the write, it reads the actor's employee row and grants and builds the subject with `overrideSubject` (`permission-grants.ts`).
4. It takes `levelOf(…, "users.accounts")` and `levelOf(…, "users.employeeTypes")`, and the same two from the state before the write.
5. If either was Edit or above before and is below Edit after, it refuses: "This change removes your own access to manage users."
6. It covers role edits, person edits, resets and bulk. In bulk, the actor's own row is skipped and reported with the reason.

An Admin actor holds Full (`resolve.ts`) unless the write moves them off Admin. The check reads the actor after the move, so it covers that case.

#### Failed load (ENG-338)

The role editor loader stops returning `grants.data ?? []` (`employee-types.$employeeTypeId.tsx`). If `grants` or `employeeType` failed, it redirects with a flash, as the person editor does (`employees.$employeeId.tsx`). No form renders, so no empty set can be saved.

#### Unentitled plans (ENG-340)

Guard 1 allows removing restrictions. The person editor route shows an upgrade modal today on such plans (`employees.$employeeId.tsx`). It shows a remove-only view instead: the person's own settings with a remove action each, and "Reset all to role". Raising or adding a level still needs the plan.

#### The Admin role in the UI

The role editor shows the Admin role read-only: the name input is disabled, the grid shows "Admin has full access" (`AccessGrid.ee.tsx`), and Save is hidden. A note says "Create a new role for different access." The server refusals above are the real check.

### Foundation E: the shop floor acts as the operator

#### Step 1: the operator's client (ENG-351)

1. In `authorize` (`auth.server.ts`), when the pinned operator is not the session user, return `getCarbonAsUserForRequest(effectiveUserId, request)`. It signs a user token with `SUPABASE_JWT_SECRET` (`client.server.ts`).
2. `bypassRls` stays as it is. MES never uses it.
3. The change reaches the 50 MES route files that use the returned `client`. Writes through the service role or Kysely do not change.
4. The implementation reads those 50 files for any that use the client as "the terminal's client" on purpose. The three seen so far (`userMiddleware`, `console.toggle`, `company.switch`) read company settings or the user's own data only.
5. Before this PR, Reject Lot (`inspection-lot.$id.verdict.tsx`) failed for every pinned operator, because the token's `sub` and `userId` differed. Step 1 fixes it.

#### Step 1: nobody pinned in

1. `GateOptions` gains `allowUnpinnedConsole: true`. In console mode with nobody pinned in, `authorize` refuses every request whose route did not opt in. The refusal is a 403, never a sign-out.
2. The only actions that opt in are pin in, pin out and the console toggle (`x+/console.pin-in.tsx`, `console.pin-out.tsx`, `console.toggle.tsx`).
3. The MES shell middleware (`middleware/user.ts`) also opts in, so the PIN overlay can render. So do `api+/session.heartbeat.ts`, `api+/system-status.ts` and `x+/location.tsx`. These keep the session and the terminal's own state and write no business data. The three read-only work center display loaders under `display+/` also opt in (see Autonomous Decisions).
4. The check lives in `authorize`, not `userMiddleware`, so it also covers MES `api+` routes (`api+/timecard.ts` has an action) and ERP `api+` routes reached through the MES proxy (`erp-proxy.server.ts`).

#### Step 2: each action checks the operator's page (ENG-350, user decision 1)

1. Every `erpPosting` call passes the `authorize` client. Caller mode then makes the ERP check each posting's existing gate, with no new check written (`shared.service.ts`). `adjustment.tsx` stops passing the service role.
2. `postingCredential` (`shared.service.ts`) does not change. It is the rule that stops a token acting for someone else.
3. MES-only writes, and postings whose gate is `{}`, get a route gate per action. The gates live in `packages/api/src/postings.ts`. A route in front of a posting calls `postingGate(name, value?)`, which reads the same rule the ERP posting checks. `combineGates` merges several gates. An MES-only write uses a named constant, such as `jobCompletePermission`, `pickingPermission` or `maintenancePermission`.

| Action (MES route) | Page and level | How |
|---|---|---|
| Inventory adjustment (`x+/adjustment.tsx`) | `inventory.quantities` Edit | ERP posting gate; route gate too |
| Issue, unconsume (`x+/issue.tsx`, `issue-scan.tsx`, `issue-tracked-entity.tsx`, `unconsume.tsx`) | `production.jobs` Edit, as now (user decision 6) | ERP posting gate |
| Scrap (`x+/scrap.tsx`, `scrap-parts.$operationId.tsx`, `entity+/$materialId.$trackedEntityId.scrap.tsx`) | `production.jobs` Edit | ERP posting gate; route gate on `scrap.tsx` |
| Complete (`x+/complete.tsx`) | `production.jobs` Create | route gate; the material issue after it posts as the system (cross-page rule 3) |
| End scan (`x+/end.$operationId.tsx`) | `production.jobs` Create, as Complete. Reaching the target closes the operation, which the database does on the quantity anyway (`sync_update_job_operation_quantities`) | route gate; the issue posts as the system |
| Finish, rework quantity (`x+/finish.tsx`, `rework.tsx`) | `production.jobs` Edit | route gate |
| Start and stop time (`x+/event.tsx`, `start.$operationId.tsx`) | `production.jobs` Create to start, Edit to end | extend the existing check (`services/production-event.server.ts`) to labor and setup |
| Step records (`x+/record.tsx`, `record.$id.delete.tsx`, `steps.inspection.tsx`) | `production.jobs` Edit | route gate |
| Batch record (`x+/batch.$batchId.record.tsx`) | `production.batches` Edit | route gate |
| Convert tracked entity (`x+/entity+/$id.convert.tsx`) | `inventory.trackedEntities` Edit | ERP posting gate |
| Picking (`x+/picking.$pickingListId.*`) | `inventory.pickingLists` Edit | route gate; the posting gate is `{}` |
| Material request (`x+/material-request.new.tsx`, `line-feed.$materialRequestId.resolve.tsx`) | the `materialRequest` row rule | RLS, as the operator |
| Maintenance (`x+/maintenance-event.tsx`, `dispatch.new.tsx`, `dispatch.$dispatchId.*`) | `resources.dispatches` Edit | ERP posting gate for issue; route gate for the rest |
| Service jobs (`x+/service.new.tsx`, `service-time.tsx`, `service.$jobId*.tsx`) | `service.jobs` Create for new, Edit for the rest | route gate |
| Timesheet (`x+/timesheet.tsx`) | your own time: company membership; another person's time or an API key: `projects.projects` Edit | `ownTimeRule` on the save and submit postings; the post of a just-submitted week runs as the system (open item, see Design Decisions) |
| End shift, idle stop (`x+/end-shift.tsx`, `idle-stop.tsx`) | as a timer End: `postingGate("operation-timer", "End")` | route gate; both write with the operator's client |

Inspections, quality issues, batch complete and rework or correction triggers already have gates. These stay ungated, because each is the operator's own state or own submission: timecard clock in and out, suggestions, location, people override, print and ITAR acknowledge.

**Default Console Operator grants.** `CONSOLE_OPERATOR_GRANTS` (`packages/ee/src/console-grants.ts`) gains two page grants at Edit: `resources.dispatches` (maintenance) and `service.jobs` (service jobs). It does not grant `projects.projects`: the timesheet postings admit a person's own time on membership. `provisionConsoleOperator` writes the grants only for a new role or a role with no grants (`consoleOperatorWork`, `console-grants.ts`). Migration `20261219090005_console-operator-page-grants` gives existing roles the two page grants, so their operators keep maintenance and service job actions. It skips a role that already names the page, and a role whose module row is not the default one (Resources at View, no Service row). A page row beats its module row, so Edit would lower a module an admin raised or lift one an admin set to None.

Enforcement is live when the PR deploys, with no notice period and no setting (user decision 1). The deploy notes hold the per-company "who loses actions" query as information.

#### ENG-354: a badly set-up operator

1. `loadConsolePinIn` (`console-pin.server.ts`) also requires a `userToCompany` row with role `employee`. Without it, the operator reads as "not pinned", and the PIN screen comes back. The terminal stays signed in.
2. `console.pin-in.tsx` makes the same check and shows "This person is not set up in this company. Ask an admin."
3. `createConsoleOperator` (`users.service.ts`) runs its four inserts in one Kysely transaction, so a failed membership insert fails the create and leaves no rows. Today that insert's failure is ignored.
4. `console.toggle.tsx` clears the pin cookie when console mode turns on, not only when it turns off.

#### The console lockout trap (user decision 9)

1. The MES avatar menu (`UserNav.tsx`, `MoreSheet.tsx`) asks before turning console mode on: "This browser becomes a shared terminal. To leave it, you need your console PIN."
2. The ERP shell stops redirecting a console session to the MES (`apps/erp/app/routes/x+/_layout.tsx`). It shows a page: "This browser is a console terminal", with "Open the MES". A sign-out ends the session but not console mode: the device cookie brings the next sign-in back to console mode.
3. The station leaves console mode with its own PIN: "Exit console mode" on the PIN pad posts to `console.toggle`. `leaveConsoleRefusal` (`apps/mes/app/services/console-toggle.ts`) refuses anyone but the station account.
4. If the station has no PIN, "Sign out of this terminal" on the PIN pad is the way out. It ends the session and forgets the terminal (`forgetTerminal`), so the next sign-in starts outside console mode.

### Migrations

All in the one PR, in this order, in `packages/database/supabase/migrations/`. Each is idempotent.

1. **`20261219090000_admin-role-per-company`** (ENG-345). Create `Admin` (`protected`, `systemType 'Admin'`) for each company without one. Move the group owner onto it when they are an active employee of that company. Move each employee on another company's role to the same-named, non-Admin role in their own company.
2. **`20261219090001_employee-type-company-fk`.** `UNIQUE ("id", "companyId")` on `employeeType`, and the FK `NOT VALID`, `ON DELETE RESTRICT`, named `employee_employeeTypeId_fkey` in place of the old single-column key. It takes only short locks.
3. **`20261219090002_console-operator-none-rows`** (ENG-331). Each deleted row is copied first to `util."migrationDeletedRow"` in the same statement, and the count goes to the deploy log. The rows are the faithful conversion of the person's legacy "no permission", so an admin can restore one from there.

```sql
DELETE FROM permission p
USING employee e, "employeeType" et
WHERE p."userId" = e.id AND p."companyId" = e."companyId"
  AND et.id = e."employeeTypeId" AND et."companyId" = e."companyId"
  AND et."systemType" = 'Console Operator'
  AND p.page IS NULL AND p.level = 'None' AND p."convertedFrom" = '{}';
```

4. **`20261219090003_app-shell-without-printers`.** `get_app_shell` without `printerRoutes`, forked from `20261110045731_user-module-submodule-order.sql`.
5. **`20261219090004_permission-foundations`**, the generated authz migration (`pnpm --filter @carbon/database authz migration permission-foundations`). It ships the new readers (B), the `supplierProcess` update (A), the location reads on their own `companyId`, and the page-exact RLS reads of the `privateReads` tables. `check_employee_type_change` drops its cross-company INSERT check, because the composite FK refuses that row.
6. **`20261219090005_console-operator-page-grants`.** The two page grants for existing Console Operator roles (Foundation E).
7. **`20261219090006_employee-employee-type-index`.** The index on `employee ("employeeTypeId", "companyId")`, built `CONCURRENTLY`, alone in its file.
8. **`20261219090007_employee-type-company-fk-validate`.** Validates the FK when no employee is on another company's role.
9. **`20261219090008_console-operator-memberships`.** Gives each active console operator the `userToCompany` row that pin-in needs (decision D3).
10. **`20261219090009_search-index-pageless-items`.** Deletes the search rows of item types with no page (decision D3).
11. **`20261219090010_employee-type-name-server-only`.** Revokes UPDATE on `"employeeType"` from the API roles and grants back every column but `name`. Migration 12 supersedes it.
12. **`20261219090011_employee-type-update-server-only`.** Revokes UPDATE on `"employeeType"` from `anon` and `authenticated` (decision D1).
13. **`20261219090012_search-company-index-server-only`.** A generated authz migration. It adds the server-only role guard to `search_company_index` (decision D2).

No migration changes the RLS read of the journal tables, because `exactReads` is service-side only.

## Design Decisions

| Decision | Choice | Rationale |
|---|---|---|
| Cross-page writes | The cross-page rule: own page gates; another page's first-class record needs that page via `ctx.can` or the gate; side effects go through the system connection; never widen `alsoWrittenBy` for them | Answered by the user. A database rule admits every database caller, not one action (review item 1) |
| ENG-361 New Part | `ctx.can` on the picked item type's page at Create, up front; the option reads the same rule | User decision 5. A system write would let Change Notices users create parts |
| ENG-356 production quantity | Drop `accounting.reporting`; any accounting write goes through the system connection | User decision 6. The function has no accounting write today (verified while writing) |
| ENG-357 Scrap and Rework | Returns Edit + Quality Issues Create, checked up front; the menu reads the same constant | User decision 6. Follows the cross-page rule |
| ENG-359 intercompany | Journal written as the system inside the Intercompany-gated function; number taken in the same transaction | User decision 6. Precedent `postMemo`; fixes the numbering gap |
| Issuing material | `production.jobs` Edit only, as now | User decision 6 |
| Refusal shape | `needsAccess` with `pages: [{ page, level }]` and `match`, built from the author's gate by `refusalReason` | The widened gate can list 10+ pages |
| Widened one-page View refusal | Name the page the author asked for | Decided in the brief. "Or any {Module} page" was rejected |
| Level words | View, Create, Update, Delete | The words on the admin screen |
| Page labels | Untranslated registry English for now | The access grid has the same gap |
| RLS `42501` | The plain `forbidden` error, logged at `warning` | Postgres words an INSERT's and an UPDATE's refusal alike, so the action and the level are unknown (review round 11) |
| `requireAffected` | One argument; the `{ table, level }` target was removed in review | No cross-page path writes through a client RLS can skip (review fix D) |
| Route refusal | Loaders throw a plain-text 403 rendered in place with an `x+` layout boundary; actions keep the flash; MES keeps the redirect | Fixes H without blowing up dialogs |
| Shared gate constants | In `{module}.models.ts` for 356, 357, 364; `itemPageGate` for 358 and 361 | The button and the server cannot disagree |
| Drift guard | One test per fixed case, as the real caller role; no "can't come back" promise | Review item 2 |
| Exact reads | `exactReads` on Journal Entries; `privateReads` (exact RLS too) on Bank Accounts, Timecards and Payroll Totals; `widenReads` leaves a gate naming either as written | Journal records have about 25 readers under other pages (root-cause follow-up) |
| Run Documents panel | Gate `getPeriodRunRelatedItems` on the run's pages | The panel shows numbers and status, no amounts |
| Person Timecard tab | `getTimeCardEntries` and `getOpenClockEntry` on `people.timecards` View; clock writes on `people.timecards` exactly | Time cards are `privateReads`; a clock-in is a timecard action |
| Journal backdoor tools | `getAccountLedger`, `getDimensionPivotLines`, `getAccountingSyncTieOutCell` add Journal Entries View | They return journal lines |
| Search | Filter by the record links of the pages the person can open, in `search_company_index_scoped` before its limit | A filter after the limit returned nothing to a Materials-only user when parts ranked first (review C, R4) |
| Pickers | Cross-module readers; the lookup operations gate on the exact `tableReadGate`, and the routes take no gate | Readers are allowed across modules today. A wider gate gave a Receipts viewer an empty picker |
| Raw database access | Stated as not covered | Review item 6 |
| Printing | Both shells read printers as the system with `getPrinterChoices`, without URLs; `printerRoutes` leaves `get_app_shell`; no own module | User decision 4 |
| Bulk edit | Page rows only, merge evaluated in the transaction | Fixes 335 and the lost update |
| Bulk reporting | Through the `table-bulk-action` job: changed, skipped, failed | Precedent notify step |
| Operators' None rows | Delete Console Operator None rows with `convertedFrom = '{}'`; leave edited ones, count them | An edit is intent |
| Claims after the migration | A `carbon/permission-cache.flush` after migrations, and again from the new ERP once its Inngest self-sync succeeds | A migration cannot reach Redis |
| Role page | "N people have their own settings", a list linking to each editor, one "Reset all to role" with a confirm | User decision 7 |
| Role form copy | States who a change does not reach | Review item 5 |
| Admin role | Read-only in the UI; refused in `writeAccessGrants` and `saveEmployeeType`, which receives the actor | Agreed in the plan |
| Missing Admin role (345) | Create a new protected Admin role; move the active group owner onto it; else manual list; old role stays | User decision 3 |
| Employees on a foreign role | Same-named role in their own company, else manual list; an Admin match goes to the manual list | User decision 3. A migration must not create admins silently |
| Cross-company guard | Composite FK, created `NOT VALID` | Refuses new cases while manual-list rows remain |
| "Active" admin | `employee.active` + `userToCompany(employee)` + `user.active`, counted under a row lock | Matches claims and the `employees` view |
| Deactivation | Guarded by the same lock and count, in one Kysely transaction | User decision 2 |
| Lock helper location | `lockActiveAdmins` in `@carbon/database/access-write` | `@carbon/auth` cannot import `@carbon/ee` (decided while writing) |
| Versioning | Fingerprint hash of grants plus type or name; no column; a stale save throws `ConflictError` | Works with an empty set |
| Self-lockout | Skip keys and the system; refuse a drop below Edit on Accounts or Employee Types | A key's creator is not present to be warned |
| ENG-340 | Removes and subset sets allowed on unentitled plans; remove-only person view | Removing a restriction needs no plan |
| Operator client | `getCarbonAsUserForRequest(operator)` | RLS judges the operator, not the terminal |
| Nobody pinned in | Enforced in `authorize` with an opt-in option | Covers MES `api+` and the ERP proxy |
| MES postings | Caller mode with the `authorize` client | The ERP checks each posting's gate |
| MES-only writes | A route gate per action from `postings.ts`: `postingGate` for a posting, a named constant for an MES-only write | The route and the ERP posting read one rule |
| Suggestions | Stay ungated | An operator's own submission, like a clock-in; gating it would take it from every default role (decided while writing) |
| MES enforcement timing | Live on deploy; no notice, no setting | User decision 1 |
| Default operator grants | Add `resources.dispatches` and `service.jobs` at Edit for new and empty roles; migration `20261219090005` adds them to existing roles. No role gets `projects.projects` | User decision 1, changed in the review of #2419. The timesheet postings admit a person's own time on membership |
| Operator membership | Pin-in refuses a non-member without a sign-out; the create's inserts run in one transaction | ENG-354 |
| JWT secret missing | **Superseded:** the server does not start without `SUPABASE_JWT_SECRET` (`required: "error"`, `packages/env/src/schema.ts`). No run-time check, refusal or blocking screen remains | User decision 8. A check that can never fire is dead code |
| Lockout trap | Confirm before console mode; ERP shows a terminal page with Sign out; the station leaves with its PIN through `console.toggle`, or by "Sign out of this terminal" when it has no PIN | User decision 9 |
| D1: `"employeeType"` UPDATE | Refused to `anon` and `authenticated` on every column (`20261219090011`). Asserted in `tests/integration/sql/authz-fixes.test.sql` | User decision. Fail closed: nothing writes the table through PostgREST. `updateEmployeeType` writes the name as the server through `writeAccessGrants` (`packages/ee/src/permissions.server.ts`). `20261219090010` had granted back every column but `name` |
| D2: unscoped `search_company_index` | A role guard as its first statement refuses `anon` and `authenticated` (`20261219090012`). It stays for server-side callers, marked `TRANSITIONAL(#1958)`. Asserted in `tests/integration/sql/rpc-privileges.test.sql` | User decision. The guard is the repo's pattern for a server-only function. A `REVOKE EXECUTE` is not safe: on this Postgres image, a call to a revoked function as an API role crashes the backend (`20260924192316_api-function-guards-not-revokes.sql`, `.claude/rules/database-migration-patterns.md`). The app calls `search_company_index_scoped` (`apps/erp/app/routes/api+/search.tsx`) |
| D3: kept changes | `20261219090008`, `20261219090009` and commit `7e119190f7` stay in this PR | User decision. `20261219090008` gives active console operators the `userToCompany` row that pin-in now requires. Without it, those operators could not pin in after deploy. `20261219090009` deletes the search rows of item types with no page. Those rows link to `/x/part/` and open a broken page. `7e119190f7` stores the intercompany journal lines natural-signed by account class (`toStoredAmount`, `packages/database/src/ledger.ts`), as the ledger reads them. The old lines stored the debit as positive and the credit as negative, whatever the account class |
| Open: MES timesheet post | Not done. The MES posts a just-submitted week through `post-timesheet` as the system (`postTimesheetEntries`, `apps/mes/app/services/projects.service.ts`) | `postTimesheetPermission` asks `projects.projects` Edit. An operator who submits their own week does not hold it, and no Console Operator role gets it. Decide whether the posting admits a person's own entries (as `ownTimeRule` does for save and submit) before it runs as the operator |

## Acceptance Criteria

Each criterion names the caller's role. "API" means the HTTP API or MCP with that user's token.

### A and H

- [ ] A user whose role holds Production › Jobs: Edit and no Accounting page edits a production quantity and saves it.
- [ ] A user with Sales › Returns: Edit and no Quality page does not see Scrap or Rework on a return line. The same call through the API is refused with "You need Quality › Issues: Create".
- [ ] A user with Accounting › Intercompany: Create and no Journal Entries page saves an intercompany transaction. It takes exactly one journal number.
- [ ] The same user's direct PostgREST insert into `journal` is refused.
- [ ] An intercompany save is booked in the current company, whatever source company the caller sends. A save whose target is the current company, whose two accounts are the same, or that names an account or target company outside the group is refused, and the journal sequence does not move.
- [ ] A user with Purchasing › Suppliers: Edit edits a supplier process.
- [ ] A user with Sales › Customers: Edit adds a customer part number and reads it back.
- [ ] A user with Items › Change Notices: Create and no Parts page does not see New Part. The API call is refused with "You need Items › Parts: Create". With Items › Materials: Create, they create a new Material.
- [ ] A user with Items › Materials: Create and no Parts page saves a new supplier part for a material. A Parts-only user cannot press Save for a material.
- [ ] A user with Projects › Reports: View and no People › Employees: Edit does not see Remind on the missing-time report. The API call is refused and names the page the user lacks (People › Employees: Update).
- [ ] A user with Accounting › Payment Terms: View calls `getJournalEntry` through the API. The body carries `needsAccess` with `accounting.journalEntries` and `View`.
- [ ] A user without Accounting › Journal Entries opens `/x/journal-entry/je_1001`. The URL stays, and the page says "You need Accounting › Journal Entries: View".
- [ ] A refused save in a form keeps the form and shows the reason in the toast.
- [ ] The auth log line for a refusal holds the gate and not the user's claims.

### B

- [ ] A user with Accounting › Payment Terms: View calls `getJournalEntries` through MCP and is refused. Search shows them no journal entry.
- [ ] The same user's Payment Terms screen still loads.
- [ ] A user with Accounting › Depreciation: View and no Journal Entries opens a depreciation run. The Documents panel lists its journal numbers.
- [ ] A user with People › Employees: View and no Timecards opens a person's Timecard tab. The tab shows the `needsAccess` reason for Timecards, not the entries. The clock buttons are hidden. `clockInPerson` through the API is refused.
- [ ] A user with Accounting › Chart of Accounts: View and no Journal Entries calls `getAccountLedger` through the API and is refused. With both pages it passes.
- [ ] A user with Sales › Price Lists: View and no Customers page searches "Acme Fixtures" and gets no customer row. A Customers viewer gets it.
- [ ] A user with Items › Materials: View and no Parts page searches an item name shared by a part and a material. Only the material is returned.
- [ ] A user with Invoicing › Sales Invoices: Create and no Sales page opens a new sales invoice. The customer, contact, location and payment term pickers show options.
- [ ] A user with View on a job and no Settings page sees the print button with the company's printers and prints a label.

### C

- [ ] A Console Operator whose only own settings were converted None rows pins in after deploy and records production with the role's access, without waiting for the cache to expire.
- [ ] A bulk Add of Sales: Edit for a person whose role holds Sales › Quotes: Full and the Sales module at View leaves Quotes at Full. The person has page rows only and no Sales module row.
- [ ] A bulk run over 3 people, with one refused, sends a notification with the counts and the refused name.
- [ ] A single-person save that commits while a bulk run reads the same person is kept (wire test).
- [ ] The role page shows "2 people have their own settings". The list links to each person's editor. "Reset all to role" asks first, then clears both. A role change then reaches both.

### D

- [ ] A user with Users › Employee Types: Edit opens the Admin role and sees it read-only. A rename or grant change through the API is refused.
- [ ] A user with Users › Accounts: Edit moves the last active admin off the Admin role, and the move is refused. A deactivation of that admin is refused too.
- [ ] Two concurrent moves of a company's last two admins: one commits and the other is refused (two-connection database test).
- [ ] A user with Users › Accounts: Edit who is not an Admin lowers their own Accounts level to View. The save is refused. The same through a role edit is refused, and through bulk it is skipped with the reason.
- [ ] Two admins open the same person. The first saves. The second's save is refused with "Someone changed this since you opened it. Reload and try again."
- [ ] When the role editor's grants read fails, the page shows the error and no Save.
- [ ] An admin on a plan without the Permissions entitlement removes a person's own setting. Raising a level is refused with the entitlement message.
- [ ] A company that renamed its admin role has a new Admin role after the migration, with its active group owner on it. The renamed role keeps its grants and members.
- [ ] An insert or update of an `employee` row naming another company's role is refused by the database.

### E

- [ ] An operator with Inventory: None, pinned in, posts an inventory adjustment and is refused with the reason. With Inventory › Quantities: Edit, it succeeds and the ledger row names the operator.
- [ ] A pinned-in operator requests material and the request saves.
- [ ] A pinned-in operator with Quality › Inspections: Edit rejects a lot.
- [ ] On a console terminal with nobody pinned in, a POST to `api+/timecard` gets a 403 and the session stays. Pin in still works.
- [ ] An operator with no company membership enters their PIN. The terminal shows "This person is not set up in this company. Ask an admin." and stays signed in.
- [ ] An admin turning console mode on in the MES sees the confirm. In that browser the ERP shows "This browser is a console terminal" with Sign out.
- [ ] The station leaves console mode with its own PIN. Another operator's PIN is refused.
- [ ] A new company that turns console mode on gets a Console Operator role that holds the module grants plus `resources.dispatches` and `service.jobs` at Edit. No role gets `projects.projects`.
- [ ] Turning console mode on clears a pin cookie left from before.

## Rollout and deploy notes

### Before deploy (read-only, production)

1. Run the ENG-345 detection queries. Save the results.

```sql
-- (a) Companies with no Admin role
SELECT c.id AS "companyId", c.name
FROM company c
WHERE NOT EXISTS (
  SELECT 1 FROM "employeeType" a
  WHERE a."companyId" = c.id AND a."systemType" = 'Admin'
);

-- (b) Employees on another company's role
SELECT e.id AS "userId", e."companyId", e.active,
       e."employeeTypeId", et."companyId" AS "typeCompanyId", et.name AS "typeName",
       own.id AS "sameNameTypeInOwnCompany"
FROM employee e
JOIN "employeeType" et ON et.id = e."employeeTypeId"
LEFT JOIN "employeeType" own
  ON own."companyId" = e."companyId" AND lower(own.name) = lower(et.name)
WHERE et."companyId" <> e."companyId";
```

2. Count Console Operator None module rows that an admin saved since the conversion. The migration leaves these alone.

```sql
SELECT p."companyId", count(*)
FROM permission p
JOIN employee e ON e.id = p."userId" AND e."companyId" = p."companyId"
JOIN "employeeType" et ON et.id = e."employeeTypeId" AND et."companyId" = e."companyId"
WHERE et."systemType" = 'Console Operator'
  AND p.page IS NULL AND p.level = 'None' AND p."convertedFrom" IS NULL
GROUP BY 1;
```

3. Run the per-company "who loses actions" query for information. It lists, per company and MES action, how many active operators and employees fall below the action's page level.

```sql
WITH gates(action, page, need) AS (VALUES
  ('Inventory adjustment',          'inventory.quantities',      'Edit'),
  ('Issue, scrap, finish, steps',   'production.jobs',           'Edit'),
  ('Complete quantity, start time', 'production.jobs',           'Create'),
  ('Batches',                       'production.batches',        'Edit'),
  ('Picking',                       'inventory.pickingLists',    'Edit'),
  ('Convert or merge units',        'inventory.trackedEntities', 'Edit'),
  ('Inspections',                   'quality.inspections',       'Edit'),
  ('Quality issue',                 'quality.issues',            'Create'),
  ('Maintenance dispatches',        'resources.dispatches',      'Edit'),
  ('Service jobs',                  'service.jobs',              'Edit'),
  ('Timesheet',                     'projects.projects',         'Edit')
),
people AS (
  SELECT e."companyId", e.id AS "userId", u."isConsoleOperator"
  FROM employee e
  JOIN "user" u ON u.id = e.id AND u.active
  JOIN "userToCompany" utc
    ON utc."userId" = e.id AND utc."companyId" = e."companyId" AND utc.role = 'employee'
  WHERE e.active
)
SELECT p."companyId", g.action, g.page, g.need,
       count(*) FILTER (WHERE p."isConsoleOperator")     AS operators_losing,
       count(*) FILTER (WHERE NOT p."isConsoleOperator") AS employees_losing
FROM people p CROSS JOIN gates g
WHERE util.access_level(p."userId", NULL, p."companyId", g.page) < g.need::"permissionLevel"
GROUP BY 1, 2, 3, 4
ORDER BY 1, 2;
```

4. Count active employees with an `employee` row and no `userToCompany` row. After deploy, pin-in refuses them with the "not set up" message. The ENG-354 triage decides how to repair them.

### Deploy

> Caution: without step 1, the Carbon Cloud MES does not start after deploy.

1. Set `SUPABASE_JWT_SECRET` on the Carbon Cloud MES project. `packages/env/src/vercel-production.json` lists it for `erp` and `mes`, and neither app starts without it (`required: "error"`, `packages/env/src/schema.ts`).
2. Merge. CI applies the migrations in the order in "Migrations", then deploys the apps.
3. The permission cache flush makes every user rebuild claims once on their next request. Expect one `get_claims` per active user.
4. During the rolling deploy, an old ERP pod reads `printerRoutes` from `get_app_shell` and gets none. Its print button hides until the new pods take over.

### After deploy

1. Re-run queries (a) and (b). Every row they still return is the manual-fix list. The triage pass fixes each one, then validates the composite FK.
2. Tell admins: a role that only prints labels no longer needs Settings › Printing. They can remove that page from such roles.
3. Tell admins about the access that this PR takes away: report viewers lose missing-time reminders, the four exact pages close their API and MCP records, search narrows to openable records, and MES actions check the operator's pages.

### Generated files and docs (main agent, after subagents finish)

1. `pnpm run generate:types` after the migrations.
2. `pnpm --filter @carbon/database authz migration permission-foundations`.
3. `pnpm generate:mcp` and `pnpm check:manifest`. The digest lines of the four exact pages change.
4. Fill the `.po` catalogs for the new UI strings (`/translate`).
5. Update `.claude/rules/authz-manifest.md` and `conventions-services.md` (the cross-page rule, shared gate constants, `needsAccess`), `packages/auth/AGENTS.md` (the in-place 403), `packages/database/AGENTS.md` (`exactReads`, `lockActiveAdmins`, `accessVersion`) and `docs/content/docs/reference/permissions.mdx`.
6. Keep the two feature guides beside their code: `packages/auth/docs/console-terminal.md` (the operator client, the unpinned refusal, entering and leaving console mode) and `packages/database/docs/permission-cache-flush.md`.
7. Add the scope note to `.ai/specs/implemented/2026-10-18-page-level-permissions.md`.

### Self-hosted installs

Both apps need `SUPABASE_JWT_SECRET` and do not start without it. The self-host compose files already set it for both apps.

## Risks

| Risk | Severity | Mitigation |
|---|---|---|
| MES enforcement takes actions from operators on changed roles on day one | High | The "who loses actions" counts before deploy; the refusal names the page, so an admin knows what to grant |
| The Cloud MES deploys without the JWT secret | High | The caution step before deploy. The app refuses to start, so no terminal runs without the secret |
| One PR touches auth, RBAC, RLS readers, MES and migrations | High | Each foundation has its own tests; the acceptance list runs per foundation; migrations are idempotent |
| The `getUserScopedClient` token works for an operator with no `auth.users` row only by inference | Med | An acceptance test pins a pinned-in operator's RLS read and write |
| A missed caller of a newly exact read breaks a screen | Med | The flag covers four pages; the five known callers are fixed; the remaining callers were checked |
| The ENG-345 migration raises a group owner to Full | Low | It is the owner; the pre-deploy query names every company |
| The permission cache flush spikes `get_claims` load once | Low | One call per active user, spread over their next requests |
| Rows on the manual-fix list keep a foreign role | Low | The FK is `NOT VALID` and refuses new cases; the triage pass empties the list |
| A listed row's foreign role is deleted before the triage pass | Low | The row then names no role; it already resolved to none. The triage pass sets a role of its own company |

## Open Questions

> All resolved. Each line holds its answer and its source.

- [x] How is a cross-page write decided? — **Answer (user):** the cross-page rule in Foundation A.
- [x] When does MES enforcement go live? — **Answer (user, decision 1):** on deploy, with no notice period and no setting. New and empty Console Operator roles gain the Maintenance and Service jobs pages. No role gains Timesheets (`projects.projects`): the timesheet postings admit a person's own time on membership. Existing roles do not change. **Changed (user, review of #2419):** existing roles get the two page grants by migration (`20261219090005`).
- [x] Does the last-admin guard cover deactivation in this PR? — **Answer (user, decision 2):** yes; `deactivateAs`'s employee writes move into one Kysely transaction with the lock and count.
- [x] What does ENG-345 do for a company with no Admin role? — **Answer (user, decision 3):** create a new protected Admin role; move the group owner onto it when they are an active employee of that company, else list the company; the old role stays normal; foreign-role employees move to the same-named role, else a manual list; add a composite FK.
- [x] How do label printers stop needing Settings? — **Answer (user, decision 4):** the ERP shell reads printers as the system, `printerRoutes` leaves `get_app_shell`, and admins get a note. No own module.
- [x] How does ENG-361 check Parts? — **Answer (user, decision 5):** `ctx.can` on the picked item type's Create page up front; the button reads the same rule.
- [x] What do issuing, production quantity, ENG-357 and ENG-359 need? — **Answer (user, decision 6):** issue needs Jobs Edit only; production quantity drops `accounting.reporting`; 357 needs Returns Edit + Quality Issues Create up front; 359 writes its journal as the system with the number in the same transaction.
- [x] What does the role page show? — **Answer (user, decision 7):** "N people have their own settings", one "Reset all to role" with a confirm, and a list linking to each person's editor.
- [x] What happens without `SUPABASE_JWT_SECRET`? — **Answer (user, decision 8):** the secret goes on the Cloud MES before deploy. **Superseded:** the app does not start without the secret (`required: "error"`), so `12c7f220138` deletes the run-time refusal and the blocking screen.
- [x] Is the lockout trap in this PR? — **Answer (user, decision 9):** yes; a confirm in the MES and a terminal page with Sign out in the ERP. The station leaves with its own PIN through `console.toggle`, or by "Sign out of this terminal" when it has no PIN.
- [x] What shape does a refusal take? — **Answer (research A, accepted):** `needsAccess` with pages and level, from the author's gate, with admin-screen level words and untranslated labels.
- [x] What does an RLS refusal name? — **Answer (review round 11):** no page. A `42501` is the plain `forbidden` error, logged at `warning`.
- [x] How do route refusals behave? — **Answer (research A, accepted):** loaders throw a 403 in place with an `x+` boundary; actions keep the flash; MES is checked separately and keeps the redirect.
- [x] How is "exact" expressed? — **Answer (research B, accepted):** an `exactReads` page flag on 4 pages that `readGate` respects.
- [x] What happens to the callers an exact gate breaks, and to the backdoor tools? — **Answer (research B, accepted):** run pages gate the run panel; the person tab needs Timecards View; clock writes need Timecards exactly; three journal tools add Journal Entries.
- [x] How does search filter? — **Answer (research B, accepted):** by the page each result's link opens, items by `pageOfRow`.
- [x] How do pickers fill? — **Answer (research B, accepted):** cross-module readers. The lookup operations gate on the exact `tableReadGate`, and the six routes take no gate.
- [x] How does bulk edit save? — **Answer (research CD, accepted):** page rows only, merge evaluated in the transaction, reported through the bulk job.
- [x] What clears operators' None rows and their cached claims? — **Answer (research CD, accepted):** a migration on `convertedFrom = '{}'` and a flush of the cached claims; edited rows are counted and left.
- [x] How are saves versioned? — **Answer (research CD, accepted):** a fingerprint hash, no column, and a stale save throws `ConflictError`.
- [x] Whose access does self-lockout check? — **Answer (research CD, accepted):** the acting user's, never an API key's or the system's.
- [x] What is allowed on an unentitled plan? — **Answer (research CD, accepted):** removes and subset sets, with a remove-only person view.
- [x] Where is "nobody pinned in" enforced, and how do MES writes check pages? — **Answer (research E, accepted):** in `authorize` with an opt-in; postings in caller mode; MES-only writes get route gates from shared constants.
- [x] Does `updateProductionQuantity` write accounting data? — **Answer (code, checked while writing):** no; it writes `productionQuantity` only (`production.server.ts`).
- [x] Can the composite FK be added directly? — **Answer (code, checked while writing):** it needs `UNIQUE ("id", "companyId")` on `employeeType` first (`20230123004339_employee-types.sql`), and `NOT VALID` while manual-list rows remain.
- [x] Where does the last-admin lock live, given `@carbon/auth` cannot import `@carbon/ee`? — **Answer (decided while writing):** `lockActiveAdmins` in `@carbon/database/access-write`.
- [x] Do suggestions get a gate? — **Answer (decided while writing):** no; an own submission, and the user's default-grant list does not include Suggestions.
- [x] Can the MES shell render the PIN overlay when unpinned requests are refused? — **Answer (decided while writing):** the shell middleware, the heartbeat, the system status and the location route also opt in; they write no business data.

## Autonomous Decisions

Decided while writing the implementation plan and in review, in autonomous mode.

- [x] How does a refused action stay on the form, when `authorize` can only throw? — **Autonomous:** if `staysOnForm(request)` is true, `authorize` throws a redirect to the request's own path with the `needsAccess` flash; else it redirects to `/x` as today. — A thrown non-redirect replaces the page with the boundary. The browser check of the A13 criterion covers a fetcher, because a fetcher's same-page flash can be lost.
- [x] Does the MES logout route opt in to `allowUnpinnedConsole`? — **Autonomous:** no. — It is `apps/mes/app/routes/_public+/logout.tsx` and calls no `authorize`, so no refusal reaches it.
- [x] Is the ENG-359 proof a unit test? — **Autonomous:** a database test that calls the real service function and checks the journal row and the sequence. — `.claude/rules/testing.md` forbids mocking first-party modules, and the truth is in Postgres.
- [x] Where do the RLS drift tests live? — **Autonomous:** one file, `tests/integration/sql/permission-foundations.test.sql`, for the `journal` insert (359), `supplierProcess` (360), `customerPartToItem` (334) and the composite foreign key. — The same `act_as` setup serves every case.
- [x] What does the ENG-345 migration do when a foreign role's name matches more than one role in the employee's company? — **Autonomous:** it moves nobody; the employee stays on the manual-fix list. — A migration must not guess, as it must not create admins.
- [x] What is the new Admin role called when the company already has an untyped role named "Admin"? — **Autonomous:** `Admin` anyway. — No unique constraint covers the name, and the spec keeps the old role as it is.
- [x] Where do the "own settings" list and "Reset all to role" live? — **Autonomous:** a modal route `x+/users+/employee-types.$employeeTypeId.overrides.tsx`, and a bulk action `users.resetToRole` in `BULK_ACTIONS`. — Precedents: `operators.reset-pin.$operatorId.tsx` and the `users.permissions` bulk action.
- [x] How does the ENG-340 remove-only view render? — **Autonomous:** a `removeOnly` prop on `EmployeePermissionsForm.ee.tsx`, default `false`. — The write-time checklist asks for a prop that keeps the old behavior.
- [x] How does the ERP turn the in-place 403 on? — **Autonomous:** `loadersRefuseInPlace: true` in the `registerCarbon` call of `apps/erp/app/modules/carbon.server.ts`; the default is a redirect. — One registration holds the app's `api` binding and this choice.
- [x] Which name does a refusal give for a gate with several pages? — **Autonomous:** the pages the caller lacks, each with its own level (`refusalReason`). — Naming pages the caller already holds misleads the admin.
- [x] Where do the route refusal decisions live, so they can be tested? — **Autonomous:** pure functions `refusalOutcome` and `refusesUnpinnedConsole` in `packages/auth/src/services/session-access.ts`. — `.claude/rules/testing.md`: pull the decision out and test it by value.
- [x] Where do the MES route gates come from? — **Autonomous:** `packages/api/src/postings.ts`. A route in front of a posting calls `postingGate(name, value?)`, and `combineGates` merges several. An MES-only write uses a named constant: `jobCompletePermission`, `jobFinishPermission`, `jobStepRecordPermission`, `batchRecordPermission`, `pickingPermission`, `maintenancePermission`, `serviceJobCreatePermission` or `serviceJobEditPermission`. — `postingGate` reads the rule the ERP posting checks, so the route and the posting cannot disagree.
- [x] Which component shows the ERP terminal page? — **Autonomous:** `apps/erp/app/components/ConsoleTerminal.tsx`, copied from `apps/erp/app/components/MfaEnrollmentRequired.tsx`. — Both are a screen in the shell, never a redirect.
- [x] How is the operator-client risk ("works only by inference") tested? — **Autonomous:** a database test signs a token with `getUserScopedClient` for an operator with no `auth.users` row, then reads and writes through PostgREST. It skips without `SUPABASE_JWT_SECRET`. — This is the acceptance test the Risks table asks for.
- [x] How do cached claims learn of a migration? — **User:** a post-migration flush of `permissions:*` driven by an Inngest event, not a hand-bumped salt. — Nobody has to remember a bump.
- [x] How are the migration files created while `crbn up` runs? — **Autonomous:** write each file's SQL outside the migrations folder, then move it in with a `supabase migration new` style UTC timestamp. — A migrate run records a file created empty as applied; a move puts the file in whole.
- [x] What does a bulk edit of one page do to the person's module own setting? — **Autonomous:** the module own setting goes, as step 5 says. Its level stays as a page row on each page of that module that the edit did not choose, where it differs from the role. — Dropping it alone would lower pages the admin did not touch. That contradicts "preserve behavior unless the spec asks".
- [x] Which module has "no sub pages"? — **Autonomous:** a module whose only page is the module itself (`documents`). It keeps its one module row, compared with `rowLevel` as before. — `pagesOf` returns no page for a module id other than this case.
- [x] What wins when one bulk edit sends a module row and a page row of that module? — **Autonomous:** the page row. `bulkEditGrants` expands the module rows first, then applies the page rows. — Before this change the page override beat the module row in `levelOf`.
- [x] Which subjects may send a `merge` change? — **Autonomous:** a person only. A role or a key gets a `ValidationError`. — Only a person has a role to merge with, and the key cap check reads `set` only.
- [x] What does `changed` mean? — **Autonomous:** the person's own grants changed, or the person moved to another employee type. — A type move changes what the person holds.
- [x] How does the lock test hold the person row and save? — **Autonomous:** with `backendPid` and `waitUntilBlocked` from `row-lock-race.ts`. The holder writes the save with `replaceGrants` in its own lock transaction. — `raceBehindRowLock` takes only a `trackedEntity` row, and its holder cannot write.
- [x] Where does "always in the background" live? — **Autonomous:** an `alwaysInBackground` field on `BulkActionDefinition` in `table-jobs.server.ts`. — Only the server path reads it, so the shared `BulkActionMeta` stays as it is.
- [x] What does the selected-users path answer? — **Autonomous:** a redirect with the flash, through `respond(...).redirect`. — The selection posts as a navigating form, not through a fetcher.
- [x] How does an MES terminal with nobody pinned in keep the PIN pad when every page loader refuses it (review Blocker 1)? — **Autonomous:** the refusal stays a 403 for loaders and actions, and its body carries `refusal: "consoleUnpinned"` (`consoleUnpinnedBody`, `packages/auth/src/utils/console-unpinned.ts`). The MES shell (`apps/mes/app/routes/x+/_layout.tsx`) gets an `ErrorBoundary` that, for that marker, renders the shell from its own loader data with an empty page and the PIN pad. — No redirect, so no loop to guard; a stable marker, not the message text; page loaders read no business data. Same shape as the ERP shell's `ErrorBoundary` → `ConsoleTerminal`.
- [x] What does the new MES shell boundary show for any other error? — **Autonomous:** `RootErrorBoundary`, the screen the root boundary showed before. — Preserves behaviour; the ERP's `RouteErrorBoundary`-in-place is a separate UX change.
- [x] How does a problem line name the person? — **Autonomous:** by `user.fullName`, from one read after the writes. If the read fails, the line names the id. — `problemLines` takes a readable name, like the job and batch lines.
- [x] Which level type does `ACCESS_LEVEL_WORD` take? — **Autonomous:** `GateLevel`, not `Level`. — `None` asks for nothing and has no admin-screen word.
- [x] How does `useLevelWord` read the levels in `@carbon/react`? — **Autonomous:** a type-only import of `Level` and a map with the same five Lingui strings. — `@carbon/database` is only a devDependency of `@carbon/react`, so a runtime `LEVEL_ACTION` import is not safe there.
- [x] What about the second importer of `useLevelWord`? — **Autonomous:** `AccessHolders.ee.tsx` also imported it from `AccessGrid.ee.tsx`. It now imports it from `@carbon/react`. — The move breaks that import otherwise.
- [x] Which user does the foreign key insert case use? — **Autonomous:** a fourth user with a `user` row and no `employee` row. — An employee id with no `user` row raises `foreign_key_violation` from another key, so the case stayed green with the composite key dropped.
- [x] Where does the ERP shell log a failed printer route read? — **Autonomous:** `log.warning`, and the shell sends `[]`. — The shell reads printing as optional, as it reads the audit log flag and the changelog.
- [x] Which link does each search entity type open? — **Autonomous:** the `getLink` of `search-config.ts` (`/x/person/`, `/x/sales-rfq/`, `/x/sales-invoice/` and the others). An item takes its page from its first tag, its `type`. — A Fixture item links to `/x/part/`, so its link names the wrong page. Its type names no page, so the search drops it.
- [x] How does the exact-read test prove that a call passes? — **Autonomous:** it checks the gate with `refusalOf(ctx, fn.permission, input)`. A refusal calls the real function. — The employee lives in a rolled-back transaction, so PostgREST cannot see the company, and the body would read nothing real.
- [x] Do `clockInPerson` and `clockOutPerson` change? — **Autonomous:** no. Their gate is already `{ "people.timecards": "View" }`. The `exactReads` flag makes it exact.
- [x] Which row fields does `accessVersion` hash? — **Autonomous:** only `module`, `page` and `level`. It drops every other field before it hashes. — `readGrants` also returns `convertedFrom`, and a save clears it. The version must not change for that reason alone.
- [x] When does guard 1 read the old rows? — **Autonomous:** inside the transaction, under the subject lock. On a plan without the feature, a person's `remove` passes, and a person's `set` passes only if every row it stores is held now at the same level. A role, a key and a `merge` still need the plan. — `.claude/rules/concurrency.md` rule 1: a read before the lock does not protect the write.
- [x] Which lock comes first when a person on the Admin role is moved? — **Autonomous:** `lockActiveAdmins`, then the subject row. — Two moves that each lock their own row first, then every Admin, deadlock. A deactivation locks the Admins first too.
- [x] How does `saveEmployeeType` refuse a rename of the Admin role? — **Autonomous:** `writeAccessGrants` writes an existing subject's `subjectRow` after the lock and guard 3. A new subject's row is written first, then locked. — The rename never runs on the Admin role, so `saveEmployeeType` needs no second check.
- [x] Does the self-lockout guard cover the bulk edit? — **Autonomous:** yes. The bulk run passes the actor that the actor's claims give. — The spec says the guard covers bulk.
- [x] Which `extra` does a key's version use? — **Autonomous:** null. — The spec names a version for a person and a role only.
- [x] Does "Reset all to role" need the Permissions plan? — **Autonomous:** no. `users.resetToRole` has no `feature`, and each reset is a person's `set: []`, which guard 1 lets through. — The spec offers "Reset all to role" in the remove-only view of a plan without the feature.
- [x] Which people does a reset touch? — **Autonomous:** only the given ids that are still active members of the role with their own settings (`readRoleOverridePeople`, read in the run). Every other id is skipped. Its params are `{ employeeTypeId, ip? }`; `ip` goes on the audit event, as in `users.permissions`. — A list read when the confirm opened can be stale by the time the job runs.
- [x] Who is the actor of a reset? — **Autonomous:** the user who started it, with the role and permissions of their fresh claims. — The self-lockout guard runs only for a user actor.
- [x] How does the count find "own settings"? — **Autonomous:** an `EXISTS` on `permission` in place of the plan's join and `count(DISTINCT …)`. — It counts the same people, and the people list reuses the same query.
- [x] Does the MES shell loader opt in to `allowUnpinnedConsole`? — **Autonomous:** it needs no change. It calls no `authorize`; `userMiddleware` opts in for it. — It reads the session with `requireAuthSession`.
- [x] Which MES route wants the terminal's client? — **Autonomous:** only `x+/company.switch.$companyId.tsx`. It now refuses in console mode with a 403. — With an operator pinned in, its company list is the operator's. The shell offers no switch in console mode.
- [x] How does the operator client test skip? — **Autonomous:** it reads the anon key and the JWT secret from `.env.local` and skips when the stack or the secret is missing. — `.claude/rules/testing.md` forbids a gate on an environment variable nobody sets. `crbn up` writes both values, so CI runs it.
- [x] The Kysely transaction of `createConsoleOperator` writes outside RLS. What keeps the old check? — **Autonomous:** `addConsoleOperator` refuses unless the caller holds Edit on Accounts and Create on Employees (`ctx.can`). — The RLS-checked inserts required both. Precedent: `createEmployeeAccount` checks what RLS would have before its reuse transaction.
- [x] Which input field names the New Part's type, and which type does the passing case use? — **Autonomous:** `newPart.itemType`, whose enum is `Part` or `Tool`. The database test's passing case adds a Tool with `parts.tools` Create, not a Material. — The function refuses a Material before the gate (`items.server.ts`, `addChangeNoticeAffectedItem`).
- [x] Does the supplier part server check change? — **Autonomous:** no. — `createSupplierPart` gates on `service.itemRule("Create", { id: "itemId" })`, a row rule, not an inline gate. `itemPageGate` serves the form only.
- [x] Where is the New Part option, and which type does it read? — **Autonomous:** in the change-type select of `AffectedItemForm.tsx`, not `lock-ui.tsx`. It reads `itemPageGate("Part", "Create")`; `lock-ui.tsx` is unchanged. — The New Part mini-form has no type field and always mints a Part (`changeNoticeNewPartValidator`).
- [x] What does the supplier part form do before an item is picked? — **Autonomous:** `type` is optional. The fields stay editable, and Save stays disabled until an item is picked and its gate passes. — Disabling every field until the pick would change the form for users who hold the page.
- [x] How does the intercompany function check the accounts it writes? — **Autonomous:** one read on `asSystem.pg` (`intercompanyAccountClasses`) refuses with `NotFoundError` unless the target company and both accounts belong to the company group. — `refuseUnlessOwned` takes a table with `companyId`, and `account` has `companyGroupId` only. The target company needs the same check, because the system write skips the RLS that checked it before.
- [x] In which order does a deactivation lock? — **Autonomous:** the Admin lock first (`lockAdminsIfChanged`), then the person's `employee` row `FOR NO KEY UPDATE`. If the person moved onto Admin after the first lock, `lastAdminBlock` takes the Admin lock again. — A move takes the same order, so a move and a deactivation cannot deadlock. The second lock waits only on a row that joined the Admins, and no writer of that row waits on this deactivation.
- [x] Which deactivation function does `guarded-code.json` name? — **Autonomous:** `deactivateAs` in `packages/auth/src/services/users.server.ts`. — It runs the employee branch's transaction. The check reads top-level functions.
- [x] How is the `userPermission` write scoped? — **Autonomous:** by the user id, under a row lock. The table has no `companyId` column; the company is a value in the key map. The audit takes the grants from the `permission` delete's `RETURNING`.
- [x] Where does `staysOnForm` live, so `authorize` can call it? — **Autonomous:** in `packages/auth/src/services/session-access.ts`, re-exported by `@carbon/auth/auth.server`. `packages/api/src/carbon.server.ts` imports it from there, and its tests moved into `session-access.test.ts`. — `@carbon/api` depends on `@carbon/auth`, so auth cannot import it back. A second copy would drift.
- [x] Does `refusalOutcome` take `consoleAccount`? — **Autonomous:** no. — It decides nothing there. The terminal account case only changes the reason, in `routeRefusalReason`.
- [x] Where does a refused save that stays on its form go? — **Autonomous:** to the path and search of the `Referer`. — `staysOnForm` already proved that the `Referer` is the action's own page. `request.url` carries `.data` and the `index` parameter.
- [x] Does `result.ts` stop logging the cause? — **Autonomous:** no. `authorize` passes `{ reason }`, so no claims reach the log. — Every other `error()` caller needs its cause in the log. Spec point 4 asks only to stop passing the claims.
- [x] What does the ERP shell boundary show on a console terminal? — **Autonomous:** the terminal page. The `x+/_layout.tsx` `ErrorBoundary` reads the shell data and shows `ConsoleTerminal`, else `RouteErrorBoundary`. — The pages under the shell refuse a terminal with nobody pinned in. Their 403 reaches this boundary.
- [x] Does the terminal page link to the MES? — **Autonomous:** yes, "Open the MES" beside Sign out. — The old redirect took the terminal to the MES. The link keeps that path.
- [x] Where does the console mode confirm live? — **Autonomous:** `ConsoleModeConfirm` in `apps/mes/app/components/UserNav.tsx`, opened through `useUserNav`, which both menus use. Turning console mode off asks nothing. — `ItarDisclosure` is shared by both menus the same way.
- [x] How does an API key's MES posting run? — **Autonomous:** as the system. `callerAuthorization` (`apps/mes/app/services/erp.ts`) treats a client with a `carbon-key` header like the service role. The routes keep their API key checks. — The signed call carries only the `Bearer` header, and the ERP refuses the anon token in it (`postingCredential`). Every API key posting would fail.
- [x] How does a service that posts through an injected `post` get the operator? — **Autonomous:** the route passes `erpPostingAs(client)` (`erp.ts`), `erpPosting` bound to the `authorize` client. A service that calls `erpPosting` itself takes the client. — `complete.server.ts`, `kanban-scan.server.ts`, `issue.server.ts`, `traveler.server.ts` already inject `post`, and their tests pass a fake one. `checkStrictBackflush` and the picking writes take `post` too, because the kanban and picking callers hold only the service role.
- [x] Which MES postings stay in system mode? — **Autonomous:** a posting that follows a write the request already made: the production event time cost (`postEventTime`), the picked remainder return (`returnPickedRemainders`), the step record backflush, the batch output merge, the NCR tasks (`create` `nonConformanceTasks`), the service job time cost (`postServiceJobTime`) and the maintenance labor (`postMaintenanceLabor`). — A refusal there leaves the first write without its posting. The route gate decides the action before the first write. The NCR route gate is Create, and the tasks posting asks Edit.
- [x] How does the MES disposition avoid a closed lot with no postings? — **Autonomous:** before the lot closes, the route refuses an operator without Jobs Edit (and Batches Edit for a batch completion) when the decision posts anything. — The postings now run as the operator, and they run after the one-shot close.
- [x] Does the kanban Start card need Jobs Create? — **Autonomous:** yes. `x+/start.$operationId.tsx` gates on Jobs Create. — The Start card writes its timer with the service role, so nothing else checked it. **Superseded for End shift:** `x+/end-shift.tsx` and `x+/idle-stop.tsx` gate as a timer End (`postingGate("operation-timer", "End")`) and write with the operator's client.
- [x] Where is the "Reset all to role" button? — **Autonomous:** on the role page, beside "N people have their own settings". Its confirm posts to the action of the overrides route, which reads the role's people again and starts `users.resetToRole` with their ids. The overrides modal only lists the people. — User decision: the role page shows the count with one button behind a confirm. The confirm sits outside the role's `ValidatedForm`, so its form cannot submit the role.
- [x] How does the overrides list open over the role form? — **Autonomous:** the role route renders `<RecordOutlet />` beside its form, and a new path helper `path.to.employeeTypeOverrides(id)` names the child route. — The route file `employee-types.$employeeTypeId.overrides.tsx` is a child of the role route, so the role route must render its outlet.
- [x] Does the Admin role show a count? — **Autonomous:** no. The role page and the types table show no count, link or button for the Admin role. — Own settings do not apply while a person is an Admin (`AccessGrid.ee.tsx`), so the count says nothing there.
- [x] What does a failed count read do? — **Autonomous:** the role page redirects to the types list with the failed-load flash, as a failed grants read does. The types list redirects to Users with a flash, as `employees.tsx` does for a failed type read. — A missing count would tell the admin that a change reaches everyone.
- [x] What is the version field called? — **Autonomous:** `version` in the two form validators and `expectedVersion` in `updateEmployeePermissions`, `updateEmployeeType` and `upsertAccessGrants`. The form field is `zfd.text(z.string().optional())`, so an empty hidden field sends no version. `saveEmployeeType` (`packages/ee/src/permissions.server.ts`) passes `expectedVersion` to `writeAccessGrants`. — `writeEmployeeType` calls `saveEmployeeType`, so the role's version cannot reach the guard without it. `expectedVersion` is the name `writeAccessGrants` uses.
- [x] How does the role form know it is the Admin role? — **Autonomous:** from the loader's `isAdmin` (`isAdminType`: `systemType = 'Admin'` of this company), which the route already returned. The loader still returns the whole `employeeType` row, `systemType` included. — One test of "Admin" for the grid and the form.
- [x] What does the remove-only view allow? — **Autonomous:** removing an own setting, and "Reset all to role". The employee type select is read-only, and an upgrade button shows under the list. The upgrade modal in `employees.$employeeId.tsx` is deleted. — Guard 1 lets only a remove or a subset `set` through. A move to another type is neither.
- [x] Which page type does `permissions.mdx` keep? — **Autonomous:** the entity page it already is. The new rules go into its sections and its `<AgentContext>`, with no new page. — The `carbon-docs` skill asks for a page type only when the shape changes. The page is about 2,000 words, above the entity budget, but most of that length was there before.
- [x] Which stale lines outside the planned file list change? — **Autonomous:** `docs/content/docs/building/architecture.mdx` (the "Access Denied" step and the old `<module>_<action>` keys), `.claude/rules/module-files.md` and `conventions-forms.md` (`staysOnForm` moved), and `packages/react/AGENTS.md`. — Each stale line the grep finds gets fixed. The old spec's acceptance line stays, because it is history.
- [x] Is the old spec's HTML explainer made again? — **Autonomous:** no. Only the `.md` gets the scope note. — The `.md` is the source of truth. The scope note changes no design in the old spec.
- [x] Where does the employee deactivation get its database handle? — **Autonomous:** from its caller: `deactivateUser(db, …)`. The ERP service functions pass `ctx.asSystem.pg`, and the `user-admin` job passes `getJobDatabaseClient()`. — Service code never builds its own client, and a unit test's fake `ctx.asSystem.pg` then sees the statements.
- [x] Where do the two permission bulk runs live? — **Autonomous (review Blocker 2):** in `apps/erp/app/utils/user-bulk-actions.server.ts` (`editPermissions`, `resetToRole`), with `userNames`. `BULK_ACTIONS` in `table-jobs.server.ts` keeps each registry entry: label, lists, gate, feature and params, with `run` pointing at the new file. — No module keeps its own bulk actions: every entry is in `BULK_ACTIONS`. `users.service.ts` cannot hold the runs, because they build their own database clients. The entries stay in the registry because the gates run `gateOf` when the module loads. `problemLines` and `readClaims` moved to `apps/erp/app/utils/table-jobs-helpers.server.ts`, and both files import them from there. The new file does not import `table-jobs.server.ts`, so the two files have no import cycle. `users.deactivate` and `users.invite` stay in the registry, because the blocker names only the two copied runs.
- [x] Do the MES work center display boards opt in to `allowUnpinnedConsole` (review round 2, Blocker 5)? — **Autonomous:** yes. The three loaders under `apps/mes/app/routes/display+/` (`_index.tsx`, `$workCenterId.work.tsx`, `$workCenterId.maintenance.tsx`) pass `{ allowUnpinnedConsole: true }`. This is an exception to Step 1 of foundation E, which lets only the shell, pin in, pin out and the toggle run unpinned. — A board hangs on a wall and nobody pins in on it. Without the opt-in, the first refresh after Pin Out or the idle limit gets the 403. `display+` has no error boundary, so the root error page replaces the board and stops its refresh timer. The loaders only read, through the service role scoped by `companyId`, and the folder has no action. With nobody pinned in, the read runs as the terminal account, as it did before this change. The other option, a PIN pad boundary like `x+`, was rejected. The `display+` layout leaves out the `x+` chrome on purpose (its doc comment), and a PIN pad would blank a board that nobody is there to unlock.
- [x] Where does the rule for the pages a refusal names live (review round 11)? — **Reviewer:** one `refusalReason(gate, actor, companyId)` in `packages/database/src/access/needs-access.ts`. The service-function gate, `ctx.lacks` and the route gate use it; `routeRefusalReason` keeps only the terminal-account branch. The reason is structured, `pages: [{ page, level }]` and `match: "all" | "any"`, so `@carbon/database` owns its type and its words. `ctx.lacks` returns the refusal. An RLS `42501` stays the plain `forbidden`: Postgres words an INSERT's and an UPDATE's refusal alike and never refuses a DELETE, so the action and the level are unknown.
- [x] How does step 1 of `20261219090000_admin-role-per-company.sql` carry the created Admin roles to the owner move (review round 2, Blocker 4)? — **Autonomous:** a `DO` block runs two statements. The INSERT collects the new role ids into an array. Then the UPDATE moves the owner only onto a role in that array. — The role's group comes from the AFTER row trigger `sync_create_employee_type_group`, which fires at the end of the INSERT statement. The owner's membership moves into that group, so it must exist first. The array keeps "a replay moves nobody" with no temp table. A temp table with `ON COMMIT DROP` depends on how the migration runner wraps the file in a transaction.

- [x] Which companies get the new Admin role (review round 3, Blocker 1)? — **Autonomous:** only a company that has its "All Employees" group. A consolidation elimination entity, and an onboarding that stopped before the group, get no role. — The role's group trigger adds the role to that group, so the INSERT fails without it and stops the deploy. Such a company has no people, so it needs no Admin. This narrows "every company has exactly one Admin role" to every company with people.
- [x] Which foreign-role moves does step 2 of the migration skip (review round 3, Blocker 2)? — **Autonomous:** a match that is the Admin role, a `protected` role, or a name that matches more than one role. Those people stay on the manual-fix list. — A company that renamed its admin role before the backfill keeps that role as a normal, protected role with full grants. The app seeds only the Admin role as protected, so the flag finds exactly that role. A rule on Full grants was rejected: it would skip ordinary roles that hold Full on one module.
- [x] How does a gate keep an `exactReads` page exact inside a list or an `anyOf` (review round 3, Blocker 3)? — **Autonomous:** `widenReads` leaves the whole gate as written when any entry names an `exactReads` page. The two timecard reads keep their gate (Employees or Timecards View). The balance sheet and trial balance drill-downs and `api+/accounting.analytics-lines.ts` add Journal Entries View to their Reporting gate. — An Employees entry widened to every People page let a Holidays-only user read every timecard. A per-gate "exact" marker was rejected: one rule in the one place reads widen is simpler, and no other gate names an exact page today. This makes the statement in the Timecards row above true.
- [x] How do invoice viewers read contacts and addresses (review round 3, Blocker 4)? — **Autonomous:** only their own side's rows. The `contact` and `address` rules in the manifest add a Sales Invoices branch on customer-side rows and a Purchase Invoices branch on supplier-side rows, and the two pages drop them from `readers`. A contact's side is `isCustomer`; an address's side is a `customerLocation` or `supplierLocation` row that names it. — `readers` admits a page to the whole table, so a Sales Invoices key read every supplier contact. The registry has no per-branch reader, so the rule lives in the manifest. The SQL test fails on the old policies.
- [x] What happens to main's tests that assumed the old read rules (main pull, 2026-11-30)? — **Autonomous:** `sales-invoice-customer-names.test.sql` now asserts that a Sales Invoices viewer reads customers, and `sales-invoice-field.test.ts` asserts that a Sales Invoices editor reads payment terms. `access-resolver.test.sql` writes its foreign-Admin row in replica mode, because the composite FK now refuses it. — The pickers decision in this spec admits both reads on purpose. Each test keeps the behavior it guards: invoice names stay scoped by invoice, and a new issue date still takes the invoice's term.

- [x] Who may leave console mode (review round 5; changed 2026-12-20)? — **Autonomous:** only the station's own account, and it must hold Settings › People Edit. It is pinned in as itself, or it types its own PIN under "Exit console mode" on the PIN pad, which posts to `console.toggle`. Another operator gets a 403. If the station has no PIN, "Sign out of this terminal" ends the session and forgets the terminal. — Leaving hands the browser to the station account, usually an admin. Under the round 4 rule, an operator with People Edit became that account. People Edit only turns timecards and console mode on and off, so it must not grant more. The pure `enterConsoleRefusal` and `leaveConsoleRefusal` (`apps/mes/app/services/console-toggle.ts`) hold the rule for the action and for the shell's switch.
- [x] How do the contact and address rules stay fast (review round 4, Blocker 6)? — **Autonomous:** `contact` folds each invoice page into its side's branch (`anyOf` the invoice page, or the module). `address` checks the key on the address's company, then a correlated `EXISTS` on the location with the same company. — The `IN (SELECT …)` branch inside an `OR` made every Sales user's lists scan every company's rows (2.4 → 36.6 ms at 240,000 addresses). The new shape measured at HEAD speed, and a location in one company no longer grants a read of another company's address.
- [x] Is `bulkUpdatePermissions` kept (review round 4, Blocker 8; revised round 11)? — **User decision (round 11):** yes, as a published operation that starts the Employees table's "Edit permissions" job, beside `resetEmployeeTypeOverrides` for "Reset to role", so API, MCP and agent callers can do both. Both gate on `bulkPermissionsGate` (`users.models.ts`) and refuse an API key, as the job acts as a person. `queuePermissionUpdates` and `refuseUnlessCompanyEmployees` stay deleted. This PR deletes the `update-permissions` job: nothing sends its event.

- [x] Which sensitive pages does the database itself check (root-cause follow-up)? — **User decision for journals; Autonomous for the rest:** Bank Accounts, Payroll Totals and Timecards move their tables to `privateReads`, so RLS admits only that page (plus a person's own time cards). Employees View no longer reads time cards: the person Timecard tab shows the `needsAccess` reason without Timecards View, the timesheet approval page reads the employee's clock-ins as the system, and the MES shell reads the pinned operator's own open entry as the system. Journal Entries keeps module-wide RLS (user choice: guard now, rework later), because about 25 readers (reports, period close, document panels) read journal data with other pages. The `journal-reads-reviewed` check (`@carbon/checks`) fails any new reader of journal records that has no reviewed entry, and the General Ledger now gates on Journal Entries. One known gap stays listed: the period close checklist shows Draft journal numbers to Accounting Periods View. The run's Documents panel gap is closed (review fix D, below).

- [x] How does a console terminal stay in console mode (review round 7, Blockers 1 and 2)? — **Autonomous:** the browser, not the session, holds console mode. A signed `carbon-console-device` cookie names the company; `setAuthSession` puts every new session of that company in console mode, so a Sign Out button, an expired session or an ERP sign-out followed by a passkey, Google or saved-password sign-in comes back to the PIN pad. Only the station leaving (`console.toggle`) and "Sign out of this terminal" (`forgetTerminal`) clear the cookie. When the company turns console mode off, the MES middleware signs each terminal out and clears the cookie, instead of dropping console mode on a live station session. Entering console mode needs a station PIN. The feature guide is `packages/auth/docs/console-terminal.md`. — The other option, removing every Sign Out on a terminal, cannot cover an expired session or the ERP.
- [x] Which run journals may a run's Documents panel name (review fix D, blocker 5)? — **Autonomous:** only journals whose `sourceType` is a run's (`Revenue Recognition`, `Lease Run`, `Asset Depreciation`), each only to a caller with View on its run page (`RUN_JOURNAL_SOURCES`, `accounting.models.ts`). — The ids come from the caller. The `knownGap` in `journal-reads.json` is closed.
- [x] What does a Reporting-only user see where a report opens journal lines (review fix D, blocker 7)? — **Autonomous:** nothing to click. An analytics cell, a sync tie-out period and the Reports hub's General Ledger card need Journal Entries View, as `ledgerPathFor` already decides for the statement trees. — A refused fetcher GET replaces the whole report with the error boundary.
- [x] Is the intercompany source company an input (review fix D)? — **Autonomous:** no. The function books in `ctx.company.id` and ignores a sent `sourceCompanyId`. It refuses the current company as the target and the same account on both lines. — The field could only ever hold one value. This changes the published MCP and HTTP input.
- [x] How does a refused link to a document (a `file+` PDF) answer (review fix D)? — **Autonomous:** with a plain-text 403 whose body is the `needsAccess` sentence. — A thrown `data()` in a resource route reached the browser as raw JSON.

- [x] How is a gate written (user decision, 2026-12-21)? — **User decision:** through one namespace, `Permissions.<Module>.<Page>.<Level>` from `@carbon/database/access`, never as a literal. The tree is built from `PAGES` when the module loads and typed by a mapped type over the registry, so a new page is an entry and a level above a page's `maxLevel` is a type error. Several pages, all held, are a spread. The about 40 named gates stay as aliases of their entries. `@carbon/api`'s `type Permissions` is now `Permission`. The MCP generator reads an entry through the type checker, and `gate-via-permissions` refuses a new literal. — The same page and level was written about 4,900 times in 1,600 files.

## Changelog

- 2026-11-30: Created from the foundation plan, its review and four research files. Nine product decisions answered by the user. Four points decided while writing from the code: no accounting write in `updateProductionQuantity`, the composite FK prerequisite, the lock helper's package, and the MES shell opt-ins and ungated suggestions.
- 2026-11-30: Added "Autonomous Decisions", resolved while writing the implementation plan.
- 2026-11-30: Pulled `main` (11 commits, tests now in `e2e/`). Fixed the 4 Blockers of review round 3 and recorded their decisions.
- 2026-11-30: Fixed the 8 Blockers of review round 4 and recorded their decisions. Added the root-cause note.
- 2026-11-30: Exact RLS for Bank Accounts, Payroll Totals and Timecards; the journal-reads guard; lessons for the process causes.
- 2026-11-30: Review round 7: console mode is bound to the browser (`carbon-console-device`); company-off signs terminals out; entering needs a station PIN.
- 2026-12-01: Review round 8: the MES middleware renews the device cookie on every console request; a failed plan read keeps a terminal signed in; the Console Mode switch hides from a station with no PIN.
- 2026-12-01: Review fix D: run journals only on a run's Documents panel; no journal-line drill-down without Journal Entries; one item create gate; `requireAffected` keeps one argument; the intercompany source is the current company; a refused link answers plain text.
- 2026-12-01: Review fix C: `ctx.refusal` replaces `ctx.refuse`; one exact-page helper (`readsOnItsOwnPage`); the manifest names both pages of a two-page gate; an RLS refusal by design logs at `warning`; search filters by link before its limit; `journal-reads-reviewed` skips postings. The Foundation B text now says what shipped.
- 2026-12-03: Review round 11: one structured `refusalReason` (`pages`, `match`) for every gate; an RLS `42501` is the plain `forbidden`; a flush of the cached claims replaces the key salt; `bulkUpdatePermissions` stays a published operation.
- 2026-12-19: Console mode no longer checks `SUPABASE_JWT_SECRET` at run time: the app does not start without it. Deleted the blocking screen and the switch refusals (decision 8 superseded).
- 2026-12-20: The station leaves console mode with its own PIN through `console.toggle`. "Sign out of this terminal" on the PIN pad ends the session and forgets the terminal, for a station with no PIN.
- 2026-12-20: The customer and supplier lookups gate on the exact `tableReadGate`; the six lookup routes take no gate.
- 2026-12-20: Deleted the `carbon/update-permissions` event, its job (the `TRANSITIONAL` one) and `updatePermissions`.
- 2026-12-21: `@carbon/errors` holds the service errors: `ForbiddenError`, `NotFoundError`, `ConflictError`, `ValidationError` and the others. The access-write guards throw them.
- 2026-12-21: End shift and idle stop gate as a timer End and write with the operator's client. The pinned operator is re-checked on every request, pin-in and pin-out included. The MES timesheet post still runs as the system (open item).
- 2026-12-21: Decisions D1 (`"employeeType"` UPDATE refused to the API roles), D2 (the role guard on `search_company_index`) and D3 (three kept changes). The migration list names the 13 migrations of the branch. Deleted the tests that re-ran one-off migrations. Status: Implemented.
- 2026-12-21: Every gate is named through `Permissions` (about 4,900 literals rewritten); `gate-via-permissions` refuses a new literal. `@carbon/api`'s `type Permissions` is `Permission`.

# Edit the opening cost of FIFO and LIFO items on the accounting setup Inventory step

Status: implemented on the branch, not committed · Branch: `feat/cutover-inventory-cost-edit`
Research: `.ai/research/cutover-inventory-cost-override.md`
Extends: `.ai/specs/implemented/2026-10-08-accounting-cutover.md` (section 3, step 2)

## TL;DR

- The setup wizard's Inventory step lets a user type the opening unit cost of a FIFO or LIFO item.
- A new table, `accountingCutoverItemCost`, keeps that cost until the enable.
- The page, Migration Clearing and the enable read the cost through one function, so they always agree.
- A typed cost never changes the part's own Unit Cost.
- Average rows keep their current edit. Standard rows stay read-only.
- This reverses the 2026-10-09 decision "Chosen over a stored override, which needs a schema change".

## Problem

The Inventory step derives a FIFO or LIFO item's opening cost from the cost layers dated before the cutover (`unitCostAtCutover`). The user cannot change it. Two cases block a company:

1. Stock that came in before the company priced anything has layers at £0. The opening value is £0, and the inventory account cannot tie to the old books.
2. An item whose history includes an old, expensive supplier opens at a cost the business no longer pays.

Every product in the research lets the user type the opening cost, whatever the costing method (research, pattern 1).

## Goals

- A user with Edit on accounting setup types an opening unit cost for any FIFO or LIFO row.
- The user can clear the typed cost. The row then shows the cost from the layers again.
- The page, Migration Clearing (`getMigrationClearing`) and the enable (`activateAccounting`) use the same cost for each item.
- The page shows which rows carry a typed cost, and the cost from the layers.

## Non-goals

- Several opening layers per item. One cost per item stays (research, pattern 2).
- Editing a Standard item's cost (see Q3).
- Changing the part's Unit Cost from this page for a FIFO or LIFO item (see Q2).
- Any change after the enable. The table is wizard state only.
- Showing or editing Standard in the costing method dropdown.

## Design

### Data model

New table `accountingCutoverItemCost`. The sibling is `accountingCutoverIgnoredInvoice` (`20261013131847`): wizard state, one row per company and record, read once by the enable.

| Column | Type | Notes |
|---|---|---|
| `id` | `TEXT NOT NULL DEFAULT id('acic')` | |
| `companyId` | `TEXT NOT NULL` | FK `company(id)` `ON DELETE CASCADE` |
| `itemId` | `TEXT NOT NULL` | FK `item(id)` `ON DELETE CASCADE`. A deleted item has no stock to open. |
| `unitCost` | `NUMERIC NOT NULL` | `CHECK ("unitCost" >= 0)` |
| `createdBy` / `createdAt` / `updatedBy` / `updatedAt` | audit | `*By` reference `"user"("id")` inline |

- Primary key `("id", "companyId")`. Unique `("companyId", "itemId")`.
- Indexes on `companyId`, `itemId`, `createdBy`, `updatedBy`.
- RLS: manifest rule `accountingCutoverItemCost: serviceOnly()`, with no page in the access registry (precedent: `purchaseOrderVersion`). Only Kysely reads and writes it: `setCutoverItemCost` and the cutover inventory reads. Who may save a cost is the service function's gate, `accountingActivationGate("Edit")`.
- A row stays after the enable as a record. Nothing reads it then.

### Reads (`packages/database/src/accounting-cutover/inventory.ts`)

`inventoryRowsFor` reads the company's `accountingCutoverItemCost` rows in its `Promise.all`. It picks each item's unit cost with one pure function:

| Costing method | Typed cost exists | Unit cost |
|---|---|---|
| FIFO, LIFO | yes | the typed cost |
| FIFO, LIFO | no | `unitCostAtCutover(...)` (today's rule) |
| Average | ignored | `itemCost.unitCost` (today's rule) |
| Standard | ignored | `itemCost.standardCost` (today's rule) |

`CutoverInventoryItem` gets two fields:

- `layerUnitCost`: the cost from the layers, for FIFO and LIFO. It is `null` for Average and Standard.
- `costOverridden`: `true` when a typed cost decides `unitCost`.

`getCutoverInventory`, `inventoryFor` and `getCutoverInventoryValuation` all go through `inventoryRowsFor`. So the page, Migration Clearing (`trial-balance.ts:182`) and the enable (`accounting.service.ts:22896`) use the typed cost with no other change.

### Write (`packages/database/src/accounting-cutover/inventory.ts`)

`setCutoverItemCost(db, { companyId, userId, itemId, unitCost })`, exported from `@carbon/database/accounting-cutover-reads`. In one transaction (`withTransaction`):

1. Call `refuseAfterCutover(trx, companyId)`.
2. Read the item's `itemCost.costingMethod` for the company.
3. If the item is not the company's, or its method is not FIFO or LIFO, throw a refusal.
4. If `unitCost` is `null`, delete the row.
5. Otherwise insert the row, or update `unitCost`, `updatedBy` and `updatedAt` on conflict.

### Service function (`apps/erp/app/modules/accounting/accounting.server.ts`)

`setCutoverItemCost`, a `defineServiceFn`:

- Input: `{ itemId: string, unitCost: number | null }`. `unitCost` is at least 0.
- Permission: `accountingActivationGate("Edit")` (Edit on `settings.accounting` or `accounting.reporting`).
- Body: calls the building block with `ctx.asSystem.pg`, `ctx.company.id` and `ctx.auditUserId`. A thrown refusal becomes a `rule` error with its message.
- Not tagged `@mcp`. The wizard is its only caller, as for `enableAccountingCutover`.

### Route (`apps/erp/app/routes/x+/accounting+/activation.inventory.tsx`)

The route gets an `action`:

1. Validate the body with a new `cutoverItemCostValidator` (`itemId`, `unitCost`; an empty `unitCost` clears).
2. Call `api.accounting.setCutoverItemCost`.
3. Return the result to the fetcher.

The loader also returns `canEditOpeningCost`: whether the caller holds `accountingActivationGate("Edit")`.

### UI (`apps/erp/app/modules/accounting/ui/Activation/InventoryCostTable.tsx`)

| Row | `canEditOpeningCost` | Unit cost cell |
|---|---|---|
| Average | — | as today: editable with Edit on the item's page, saves to `path.to.itemCostUpdate` |
| FIFO, LIFO | yes | editable `NumberField`, saves to the route action. When `costOverridden`, an "Edited" badge and a reset button show. The tooltip shows the layer cost. |
| FIFO, LIFO | no | read-only, tooltip as today, plus the typed cost note when `costOverridden` |
| Standard | — | read-only, as today |

The page description changes to say every FIFO and LIFO cost can be edited. The reset button sends an empty `unitCost`.

### Docs

- `apps/erp/app/modules/accounting/AGENTS.md`: the `activation.inventory.tsx` sentence, and the enable step 2 text.
- `docs/content/docs/reference/accounting.mdx` lines 136 and 154.
- `.ai/specs/implemented/2026-10-08-accounting-cutover.md`: a changelog line that points to this spec and reverses the 2026-10-09 decision.

## Design Decisions

| # | Decision | Rationale |
|---|---|---|
| 1 | One new table for the typed cost | Q1. The part's Unit Cost changes on each posted invoice and would move the opening value. |
| 2 | One pure function picks the unit cost | The page, Migration Clearing and the enable must agree (`.ai/lessons.md`, the Migration Clearing tolerance lesson). |
| 3 | One cost per item, no extra layers | `planInventoryReset` writes one layer per item today. Research pattern 2 accepts one blended cost. |
| 4 | The write refuses after the cutover | Same rule as `setCutoverInvoiceIgnored`. The enable has used the list. |
| 5 | The write refuses Average and Standard items | An Average edit must change `itemCost.unitCost`, which later postings blend from. A Standard item stays read-only (Q3). |
| 6 | A typed cost survives a change of cutover date | It is a unit cost, not a value. The on-hand quantity at the new date still multiplies it. |
| 7 | A typed cost survives a change of costing method, but only FIFO and LIFO read it | The row does no harm. It applies again if the method goes back. |
| 8 | Service function, not a direct building-block call from the route | `module-files.md` and the `route-action-shape` check. |

## Acceptance criteria

1. A user with Edit on Settings → Accounting opens the Inventory step. A FIFO row with on-hand 10 and a layer cost of £0 shows an editable unit cost.
2. The user types £2.50 on that row. The row value becomes £25.00, the row shows "Edited", and the account and grand totals rise by £25.00.
3. The Trial Balance step's Migration Clearing shows the inventory account's Carbon total with the £25.00.
4. The user clicks reset on the row. The unit cost goes back to £0 and the "Edited" badge goes away.
5. The user types £2.50 again and enables accounting. The opening cost layer for the item has quantity 10 and cost £25.00. The opening journal debits the inventory account with the £25.00.
6. After step 5 the part's Unit Cost on its Accounting tab is unchanged.
7. A user with only View on accounting setup sees the FIFO row read-only.
8. A direct call of `setCutoverItemCost` for an Average or a Standard item is refused. A call after the enable is refused.
9. An Average row still saves to the part's Unit Cost, as before.

## Open Questions (resolved)

- [x] **Q1. Where does a typed FIFO or LIFO cost live?** — **Answer:** In a new table, `accountingCutoverItemCost`. The part's Unit Cost changes on each posted invoice, so it cannot hold the opening value.
- [x] **Q2. Does a typed cost also change the part's Unit Cost?** — **Answer:** No. The page sets only the opening stock value. The part's Unit Cost keeps its own rules.
- [x] **Q3. Can a user edit a Standard item?** — **Answer:** No, it stays read-only. Later postings use the standard cost, and nobody can pick Standard in the app today.
- [x] **Q4. Who may set a typed cost?** — **Answer:** The accounting setup editors: Edit on `settings.accounting` or `accounting.reporting`. It is setup state, not a change to the part.

## Changelog

- 2026-12-01: Spec written after Q1–Q4. Approved.
- 2026-12-01: Implemented. The audit columns state `ON DELETE RESTRICT` (`no-foreign-key-without-on-delete`). `reads.test.ts` now expects the two new item fields. Acceptance criteria 5, 6 and 8 have a database test; 1–4, 7 and 9 have no browser check yet.
- 2026-12-01: Review fixes (`.ai/runs/2026-12-01-cutover-inventory-cost-edit-review.md`): one cost field for every editable row, the setup permission read from `accountingActivationGate`, no API writes on the table, `openingUnitCost` no longer exported from the reads entry.
- 2026-12-01: Round 2 review (`.ai/runs/2026-12-01-cutover-inventory-cost-edit-review-2.md`): the table is `serviceOnly()` with no page. A database test runs the service function as real callers: View on Settings → Accounting is refused, Edit on Settings → Accounting or Accounting → Reporting saves.

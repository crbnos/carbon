# One minimum charge for outside processing lines on one purchase order

> Status: draft
> Author: Raul Soonawala
> Date: 2026-12-09
> Linear: ENG-376
> Research: `.ai/research/outside-processing-shared-minimum.md`

## TLDR

Today each outside processing line pays its operation's minimum charge, so three jobs on one order pay three minimums. This spec adds 2 actions on a Draft or Planned purchase order. Move lines puts outside processing lines from separate orders onto one order. Reprice prices the lines of each process together: the order pays one minimum per process, spread across the lines in proportion to their amounts. Each line keeps its job, so job cost stays correct.

Job release and Reprice share one pricing function. That function also converts the operation's cost from the company currency to the supplier's currency, which release does not do today.

## Overview diagram

```mermaid
flowchart LR
    subgraph Before
        B1["Job released"] --> B2["One line per job operation"] --> B3["Price each line alone"] --> B4["Copied without conversion"] --> B5["One minimum per job"]
    end
    subgraph After
        A1["Job released"] --> A2["One line per job operation"] --> A3["Price each line alone"] --> A4["Converted to supplier currency"]:::hot --> A5["Move lines onto one order"]:::new --> A6["Reprice: shared minimum"]:::new
    end
    classDef hot stroke-width:3px
    classDef new stroke-dasharray:4 3
```

## Problem Statement

Job release creates one purchase order line for each outside processing operation (`purchaseOrderFromJob` in `apps/erp/app/modules/shared/shared.service.ts`). The line keeps the job (`jobId`) and the job operation (`jobOperationId`). Release prices each line alone:

```
line amount = max(operationQuantity × operationUnitCost, operationMinimumCost)
supplierUnitPrice = line amount ÷ operationQuantity
```

A supplier that anodizes a batch charges its minimum once for the batch, not once for each job in it. Carbon charges the minimum on every line.

Example: one supplier anodizes parts at 5.00 for each part. The minimum charge is 150.00. Three jobs send 20, 10 and 10 parts.

| | Job 1 (20) | Job 2 (10) | Job 3 (10) | Order total |
|---|---|---|---|---|
| Today, each line alone | 150.00 | 150.00 | 150.00 | 450.00 |
| Supplier's invoice for one batch (40 × 5.00) | | | | 200.00 |

If the three jobs send 10, 5 and 5 parts, the batch is 100.00. The supplier charges its minimum of 150.00. Carbon shows 450.00.

A user can release several jobs onto one Draft order today. The user cannot combine lines that release already put on separate orders. No action reprices lines that share an order.

Release has a second defect. `operationUnitCost` and `operationMinimumCost` hold amounts in the company currency. Release copies the result into `supplierUnitPrice`, which holds the supplier's currency, with no conversion. Example: the company currency is USD and the supplier bills in EUR at an exchange rate of 0.9. An operation that costs 5.00 USD shows 5.00 EUR on the order, not 4.50 EUR. Release computes the tax amount from the same unconverted amount.

## Proposed Solution

### 1. One pricing function

An outside processing line is a purchase order line with a `jobOperationId`. A new pure function, `priceOutsideProcessingLines`, prices one process group. A process group is the outside processing lines of one order that share one process (`jobOperation.processId`). Release calls the function with a group of one line. Reprice calls it with every line of the group.

Inputs for each line: `quantity`, `unitCost` and `minimumCost`, in the company currency. Input for the group: the order's `exchangeRate`.

The function does these steps:

1. Compute each line's base amount: `quantity × unitCost`.
2. Take the group minimum: the largest `minimumCost` of the group's lines.
3. Compute the group total: the larger of the sum of base amounts and the group minimum.
4. Spread the group total across the lines in proportion to their base amounts.
5. Compute each line's unit price in the company currency: its share of the group total divided by its quantity.
6. Convert each unit price to the supplier's currency: multiply it by the exchange rate.
7. Round each `supplierUnitPrice` with `round` at `SCALE`.

If the group minimum is not above the sum of base amounts, each line's unit price is its `unitCost` times the exchange rate.

Rules for the edge cases:

- If every base amount is 0, the function spreads the group total in proportion to quantity. Each line then gets the same unit price.
- If every quantity is 0 too, the function spreads the group total in equal parts.
- If a line's quantity is 0 and the group pays its minimum, its `supplierUnitPrice` is its share of the group total. Release does the same today.
- If the exchange rate is 0, negative or not a number, the function uses 1. The generated columns of `purchaseOrderLine` treat a rate of 0 the same way.
- If a quantity, unit cost or minimum is negative or not a number, the function uses 0.

The function stores no line amount. `purchaseOrderLine` generates the extended price from `supplierUnitPrice` and `purchaseQuantity`. A line amount rounded to the currency's decimals would change the unit price of a line that pays no minimum.

A group of one line gives today's result, converted to the supplier's currency. A job sent alone keeps its own minimum.

### 2. Job release

Release keeps its behavior, with 3 changes:

1. Release prices each line with `priceOutsideProcessingLines`, in a group of one line. Release never shares a minimum across lines.
2. Release converts with the order's exchange rate. If release adds lines to an existing order, the lines take that order's `exchangeRate`, not today's rate.
3. Release computes the tax amount from the converted price: `taxableBase(supplierUnitPrice, purchaseQuantity, 0)`.

Release adds lines to an existing order only if the order passes the target rule in section 5. The release dialog and the release check list only those orders. If a caller of `releaseJobs` names another order, release puts the lines on a new order. `releaseJobs` does the same today for an order that is not a Draft of the supplier. `releaseCheckedJobs` checks each existing order before it releases the first job. If one order fails the rule, it refuses and releases no job.

### 3. Reprice

Reprice is a manual action on a Draft or Planned order. Release and Move lines never reprice.

1. The user opens Reprice outside processing from the order's actions menu.
2. The dialog reads the preview from `getOutsideProcessingRepricing`.
3. The dialog shows each process group: the base total, the group minimum and the group total.
4. The dialog shows each line: the job, the quantity, the current unit price and the new unit price.
5. The user confirms.
6. `repriceOutsideProcessingLines` writes the new prices.

Reprice reads its inputs at the time it runs:

- The quantity is the line's `purchaseQuantity`.
- The unit cost is the job operation's `operationUnitCost`.
- The minimum is the job operation's `operationMinimumCost`.
- The exchange rate is the order's `exchangeRate`.

Reprice changes only lines with a `jobOperationId`. Other lines keep their price.

Reprice keeps each line's `taxCodeId` and `taxPercent`. If the line has a tax code, Reprice restates `supplierTaxAmount` with `decidePurchaseTaxAmount` (`apps/erp/app/modules/accounting/accounting.utils.ts`). The base is `taxableBase` of the new price, the quantity and `supplierShippingCost`. A line with no tax code keeps its tax amount, as a price edit on the line form does.

The write sends the unit prices that the preview showed. The operation computes the prices again under the order's edit lock. If one price differs from the preview, the operation refuses and writes nothing. The dialog then shows the refusal and the user opens the preview again.

### 4. Move lines

Move lines moves outside processing lines from one order to another order, or to a new order.

1. The user opens Move lines from the order's actions menu, or Move to purchase order from a line's menu.
2. The dialog lists the order's outside processing lines. A line opened from its menu starts selected.
3. The user picks a target: an existing order, or New purchase order.
4. The user confirms.
5. `movePurchaseOrderLines` moves the lines.

Move lines does these writes in one transaction:

1. It locks the source order and the target order with `withPurchaseOrderEditLock`, in id order.
2. If the target is New purchase order, it creates the order first. The new order copies the source order's supplier, currency, exchange rate, delivery and payment. Its status is Draft and its type is Outside Processing. Its `jobId` and `jobReadableId` come from the first moved line.
3. It sets each line's `purchaseOrderId` and `exchangeRate` to the target's values.
4. It sets each line's `sortOrder` after the last line of the target, in the order of the source.
5. It sets `createdFromPlanning` to false on both orders, as `clearPlanningOrigin` does for a line edit.

Move lines keeps each line's job, price, tax code, tax percent and tax amount. The user runs Reprice on the target to share the minimum.

If Move lines takes the last line from the source order, the source order stays as an empty Draft. The user deletes it. A delete needs Full on `purchasing.purchaseOrders`, and Move lines needs Edit.

### 5. The target rule

Release and Move lines use one target rule, `outsideProcessingTargetRefusal`. The rule takes a supplier and a currency. Move lines passes the source order's supplier and currency. Release passes the operation's supplier and that supplier's currency. A target order must have:

- the same supplier
- the same currency
- the type Outside Processing
- a status in the `staging` set of `purchaseOrderStatus`: Draft or Planned

The type matters because receipt posting reads `purchaseOrderType` to post outside processing cost (`accounting.service.ts`). A line on an order of another type posts as a plain purchase.

### 6. What Move lines refuses

Move lines refuses the whole request if one of these is true:

| Case | Why |
|---|---|
| The source order is not in `staging` | A released order is with the supplier. |
| The target fails the target rule | See section 5. |
| A line has no `jobOperationId` | Move lines is for outside processing lines only. |
| A line is not on the source order | The ids come from the request. |
| A line has a quantity shipped, received or invoiced above 0 | The quantity belongs to the source order's documents. |
| A shipment line or a receipt line names the line | `shipmentLine.lineId` and `receiptLine.lineId` have no foreign key. Their headers point at the source order. |
| A row of `purchaseInvoiceLine`, `nonConformancePurchaseOrderLine`, `purchaseReturnOrderLine` or `receiptFixedAssetLine` names the line | Each row belongs to a document of the source order. |
| The source order has a version | `purchaseOrderLineVersion` holds the line under the source order. A restore would bring it back. |
| The source order and the target are the same order | Nothing to move. |

### Design Decisions

| Decision | Choice | Rationale |
|---|---|---|
| When the shared minimum applies | Only when the user runs Reprice. | The user chose manual repricing. A price never changes without a confirm. |
| Release pricing | Each line alone, as today, through the shared function. | Release keeps today's totals in the company currency. Only the currency conversion changes. |
| Currency | The shared function converts with the order's exchange rate. | `supplierUnitPrice` is in the supplier's currency. Release and Reprice must agree. |
| Exchange rate on release into an existing order | The order's `exchangeRate`. | The header trigger keeps every line at the header's rate. A line at another rate would change price at the next header edit. |
| Group key | `jobOperation.processId` on one order. | The supplier charges its minimum for one process. One order already means one supplier. |
| Group minimum | The largest `operationMinimumCost` of the group. | The user can edit the minimum on each operation. The largest is never below one job's own minimum. |
| Spread of the group total | In proportion to each line's base amount. Then by quantity, then in equal parts. | The research shows a spread in proportion. A larger job carries more of the minimum. |
| Rounding | `round` at `SCALE` on each unit price. No line amount is stored. | `numeric-precision.md` stores a per-unit price at `SCALE`. A rounded line amount would change the unit price of a line with no minimum. |
| Source of unit cost and minimum | The job operation, read when Reprice runs. | The rate and the minimum stay on the operation, as the request asks. |
| Tax on Reprice | Keep `taxCodeId` and `taxPercent`. Restate `supplierTaxAmount`. | The price changes. The tax code does not. `newPurchaseLineTax` would replace a code the user changed. |
| Preview against confirm | The write sends the preview's prices and refuses on a difference. | An operation's cost can change between the preview and the confirm. |
| Status gate | A new set `staging` in `purchaseOrderStatus`: Draft, Planned. | The lifecycle rule forbids a status list in a module. `planningEditable` has the same states for another purpose. |
| Move target type | Outside Processing only. | Receipt posting reads the order type. |
| Price on Move | Move keeps the price. | Repricing is manual. The user runs Reprice after the move. |
| New order from Move | One building block, `insertOutsideProcessingPurchaseOrder`, shared with release. | Release already creates this order. Two copies would drift. |
| Empty source order | Move keeps it. | A delete needs Full. Move needs Edit. |
| Lines in one order | One line per job operation, as today. | Job cost follows `purchaseOrderLine.jobOperationId`. One line for many jobs needs a split at receipt. |
| Pricing function location | `apps/erp/app/modules/purchasing/purchasing.utils.ts`. | The function is pure. `shared.service.ts` and `purchasing.service.ts` both import it with no import cycle. |
| Permissions | Edit on `purchasing.purchaseOrders` for both writes. View for the 2 reads. | A line edit needs Edit on that page. |
| Publishing | `@mcp` on the 4 service functions. | Each is safe with its input alone. The API and an agent get the same refusals as the app. |
| Heuristic 1, tenancy | No new table. Every statement scopes by `companyId` and by the order id. | The line ids come from the request. |
| Heuristic 3, RLS | No new table or policy. | The writes run through `ctx.asSystem.pg` under the permission gate. |
| Heuristic 5, forms | Each dialog posts through a fetcher to a route action with a `validator`. | The repo's form pattern. |
| Heuristic 6, module layout | Module files and `ui/PurchaseOrder/` only. No barrel. | `module-files.md`. |
| Heuristic 7, compatibility | New service functions only. Release prices change for a supplier in another currency. | No published contract changes. The PR names the price change. |

## Data Model Changes

None. No migration. The change adds one named set to the lifecycle machine:

```ts
// packages/database/src/lifecycle/purchaseOrder.ts, sets
staging: ["Draft", "Planned"]
```

## API / Service Changes

| File | Change |
|---|---|
| `packages/database/src/lifecycle/purchaseOrder.ts` | Add the `staging` set. |
| `apps/erp/app/modules/purchasing/purchasing.utils.ts` | Add `priceOutsideProcessingLines`. |
| `apps/erp/app/modules/purchasing/purchasing.models.ts` | Add the pure refusals `outsideProcessingTargetRefusal` and `purchaseOrderLineMoveRefusal`, and the validators. |
| `apps/erp/app/modules/purchasing/purchasing.service.ts` | Add the building blocks `readOutsideProcessingRepricing`, `repriceOutsideProcessingLines`, `getOutsideProcessingMoveTargets` and `movePurchaseOrderLines`. |
| `apps/erp/app/modules/purchasing/purchasing.server.ts` | Add 4 service functions. |
| `apps/erp/app/modules/shared/shared.service.ts` | Add `insertOutsideProcessingPurchaseOrder` and `outsideProcessingTargetsRefusal`. Release calls them and `priceOutsideProcessingLines`. `purchasing.service.ts` imports this file, so the shared building blocks live here. |
| `apps/erp/app/routes/x+/purchase-order+/` | Add one route action for Reprice and one for Move lines. |

The 4 service functions:

| Service function | Input | Result | Permission |
|---|---|---|---|
| `getOutsideProcessingRepricing` | `{ purchaseOrderId }` | Each process group: `processId`, `processName`, base total, group minimum, group total. Each line: `id`, `jobReadableId`, `purchaseQuantity`, current and new `supplierUnitPrice`. | View on `purchasing.purchaseOrders` |
| `repriceOutsideProcessingLines` | `{ purchaseOrderId, lines: [{ id, supplierUnitPrice }] }` | `{ updated }`, the count of lines the write returned | Edit on `purchasing.purchaseOrders` |
| `getOutsideProcessingMoveTargets` | `{ purchaseOrderId }` | The orders that pass the target rule for the order: `id`, `purchaseOrderId`, `status` | View on `purchasing.purchaseOrders` |
| `movePurchaseOrderLines` | `{ purchaseOrderId, lineIds, targetPurchaseOrderId? }`. No target means New purchase order. | `{ purchaseOrderId, readableId, moved }` of the target | Edit on `purchasing.purchaseOrders` |

Reprice runs through `amendPurchaseOrder`, under `withPurchaseOrderEditLock`. Move takes `withPurchaseOrderEditLock` on both orders itself. Each write then locks its order rows (`FOR NO KEY UPDATE`), because finalize takes no edit lock. Each write reads the order status, the lines and the job operations after it takes the locks. Each write is one set-based `UPDATE … FROM (VALUES …)` with `companyId` and the order id in its predicate. Each write ends with `RETURNING id`. If the count of returned ids differs from the count sent, the write rolls back.

`movePurchaseOrderLines` removes duplicate ids from `lineIds`. `repriceOutsideProcessingLines` refuses a duplicate id in `lines`. Reprice clears `createdFromPlanning`, as Move does (`clearPlanningOrigin`).

Finalize needs no change. If finalize runs with `updatePrices` (the default), `updatePurchasedPrices` writes each line's `unitPrice` to its job operation's `operationUnitCost`. It also sets `operationMinimumCost` to 0. After a Reprice, each job operation gets its share of the minimum.

## Closest Sibling

- Reprice copies the line price edit: the update path of the purchase order line service function in `purchasing.server.ts`, which uses `amendPurchaseOrder` and `resolvePurchaseLineTax`. The dialog copies `ui/PurchaseOrder/PurchaseOrderFinalizeModal.tsx`.
- Move lines has no sibling. No operation in Carbon moves a line from one document to another. The target picker copies the per-supplier order select of `JobStartModal` (`apps/erp/app/modules/production/ui/Jobs/JobHeader.tsx`). The line menu item copies Duplicate in `ui/PurchaseOrder/PurchaseOrderExplorer.tsx`.
- The new order from Move lines copies the order that release creates in `purchaseOrderFromJob`.

## UI Changes

Page archetype: B, Document workspace (3-pane). The purchase order page keeps its layout.

| Where | Change | Shown when |
|---|---|---|
| `PurchaseOrderHeader.tsx`, actions menu | Add Reprice outside processing. It opens the Reprice dialog. | Shown when the order has 1 or more outside processing lines. Enabled when the order is in `staging` and the user has Edit. |
| `PurchaseOrderHeader.tsx`, actions menu | Add Move lines. It opens the Move lines dialog. | The same condition. |
| `PurchaseOrderExplorer.tsx`, line menu | Add Move to purchase order. It opens the Move lines dialog with the line selected. | The line has a `jobOperationId`, the order is in `staging`, and the user has Edit. |
| New `ui/PurchaseOrder/RepriceOutsideProcessingModal.tsx` | A table for each process group: job, quantity, current unit price, new unit price. A group row shows base total, group minimum and group total. Buttons: Cancel, Reprice. | |
| New `ui/PurchaseOrder/MovePurchaseOrderLinesModal.tsx` | A checklist of outside processing lines. A target select: the orders that pass the target rule, then New purchase order. Buttons: Cancel, Move. | |
| `JobStartModal`, per-supplier order select | List only the orders that pass the target rule. | |

Messages, one per result:

- Reprice success: "Repriced 3 lines".
- Reprice refusal on a changed cost: "Prices changed since the preview. Open Reprice again."
- Move success: "Moved 2 lines to PO000031".
- Move refusal: the case from section 6, with the line's job, for example "Job J000123 has a shipment line on this order".

## Acceptance Criteria

Pricing (unit tests of `priceOutsideProcessingLines`):

- [ ] Quantities 20, 10 and 10, unit cost 5.00, minimum 150.00, exchange rate 1: unit prices 5.00, 5.00 and 5.00. Group total 200.00.
- [ ] Quantities 10, 5 and 5, unit cost 5.00, minimum 150.00: unit prices 7.50, 7.50 and 7.50. Group total 150.00.
- [ ] One line, quantity 10, unit cost 5.00, minimum 150.00: unit price 15.00, the same as release today.
- [ ] Minimums 100.00 and 150.00 in one group below both: the group total is 150.00.
- [ ] Unit cost 0 and minimum 90.00, quantities 1 and 2: unit prices 30.00 and 30.00.
- [ ] Unit cost 0, minimum 90.00, quantities 0 and 0: unit prices 45.00 and 45.00.
- [ ] Unit cost 0, minimum 100.00, 3 lines of quantity 3: each unit price is 11.11111.
- [ ] Exchange rate 0.9, unit cost 5.00, quantity 10, minimum 0: unit price 4.50.
- [ ] Exchange rate 0 or NaN: the function uses 1.
- [ ] Quantity 0, unit cost 5.00, minimum 0: unit price 5.00.
- [ ] Unit costs 5.00 and 10.00, quantities 10 and 5, minimum 150.00: unit prices 7.50 and 15.00.

Release (integration tests):

- [ ] A supplier in EUR at rate 0.9 and an operation at 5.00 USD: release writes `supplierUnitPrice` 4.50. `unitPrice` reads 5.00.
- [ ] Release into an existing Draft order at rate 0.9, with today's rate at 0.95: the line's `exchangeRate` is 0.9.
- [ ] A supplier in the company currency: release writes the same prices as before this change, rounded to 5 decimal places per unit. One exception: an operation with quantity 0 and minimum 0 released at 0.00 and now releases at its unit cost, with `purchaseQuantity` 1.
- [ ] `releaseJobs` with the id of an order of type Purchase: the lines go on a new Outside Processing order.
- [ ] `releaseCheckedJobs` with the id of an order of type Purchase, or of a Draft order in another currency: it refuses. The job stays in its status, and no line goes on that order.
- [ ] A supplier whose only Draft order is of type Purchase: release asks for no choice.
- [ ] The release dialog lists Draft Outside Processing orders of the supplier, and no order of type Purchase.

Reprice (integration tests):

- [ ] An order with 3 lines of one process (quantities 10, 5 and 5): after Reprice, the order total is 150.00 plus tax.
- [ ] An order with 2 processes: each process gets its own group minimum.
- [ ] A line with no `jobOperationId` keeps its price.
- [ ] Reprice keeps `taxCodeId` and `taxPercent`. On a line with a tax code, `supplierTaxAmount` equals `taxableBase` of the new price times `taxPercent`, rounded to the currency's decimals.
- [ ] A line with no tax code keeps its `supplierTaxAmount`.
- [ ] Reprice on an order in To Receive: refused, nothing written.
- [ ] An operation's unit cost changes after the preview: Reprice refuses and writes nothing.
- [ ] A user with View but not Edit on `purchasing.purchaseOrders`: the app shows no Reprice action, and the service function refuses.
- [ ] Finalize with `updatePrices` after Reprice: each job operation's `operationUnitCost` equals its line's `unitPrice`.

Move lines (integration tests):

- [ ] Move 2 of 3 lines from order A to Draft order B of the same supplier and currency: B shows the 2 lines after its own lines. Each line keeps its job and price. A keeps 1 line. `createdFromPlanning` is false on both orders.
- [ ] Move to New purchase order: Carbon creates a Draft Outside Processing order with the source order's supplier, currency, exchange rate, delivery and payment. Its job badge shows the first moved line's job.
- [ ] Move refuses each case of section 6 and writes nothing. One test for each row.
- [ ] Move refuses a line id from another order and a line id from another company.
- [ ] Two Move requests for the same line at the same time, on two connections: one moves the line, the other refuses.
- [ ] Move the last line from order A: A stays as an empty Draft.

Lifecycle:

- [ ] `packages/database/src/lifecycle/lifecycle.test.ts` passes with the `staging` set.

## Risks

| Risk | Severity | Mitigation |
|---|---|---|
| Release prices change for a supplier in another currency. | Med | Same-currency suppliers see no change, and a test proves it. The PR names the change. |
| Reprice replaces a price that the user typed on an outside processing line. | Med | The dialog shows each change first. The user confirms. |
| A reopened order: finalize already set each operation's minimum to 0 and its unit cost to the line price. Reprice then keeps the current prices. | Low | The dialog shows the result before the write. |
| `supplierUnitPrice` rounds to 5 decimals. A line's extended price can differ from its share of the group total by up to `purchaseQuantity` × 0.000005. | Low | The difference stays below 0.01 for a quantity below 2,000. |
| After a move, the source order's job badge can name a job that is no longer on it. | Low | The badge has no effect on cost or posting. |
| Two writers change the same orders at the same time. | Med | Both writes lock both orders in id order. A two-connection test proves it. |

## Open Questions

> HARD STOP: Do not proceed with implementation until these are answered.

- [x] When does the shared minimum apply: at release, at Move, or only on demand? — **Answer:** only on demand, through Reprice. Release and Move lines never reprice.
- [x] Must outside processing prices convert to the supplier's currency? — **Answer:** yes. Release and Reprice share one pricing function, and the function converts. The release fix ships in this change.
- [x] How many minimums does one order pay? — **Decided:** one for each process. Research: the Master PPO spreads one minimum across the orders of one process.
- [x] How does the group total reach each job? — **Decided:** each line keeps its job, and the group total spreads in proportion to base amounts. Job cost follows `jobOperationId`, so receipts need no split.
- [x] How does a user combine lines on separate orders? — **Decided:** Move lines, to an existing order or a new order. Release can already add lines to an existing Draft order.
- [x] Which order types can take a moved line? — **Decided:** Outside Processing only. Receipt posting reads `purchaseOrderType`.

## Changelog

- 2026-12-09: Created.

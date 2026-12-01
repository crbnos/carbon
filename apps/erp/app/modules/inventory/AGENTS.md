# Inventory Module

Stock by location and storage unit: receipts, shipments, stock and warehouse
transfers, picking lists, kanbans, inventory counts, serial and batch
tracking, traceability, and storage rules.

This file holds only what the code and the tests cannot say. How a feature
behaves is in its tests; why a function does what it does is in its doc comment.
If this file and the code disagree, the code is right: fix this file.

## The rules are the test titles

Each test title states one rule of the module. List them before you change
anything:

```bash
# Database tests: run on every pull request
cd e2e && pnpm exec vitest list database/inventory
# Unit tests beside the code
cd apps/erp && pnpm exec vitest list app/modules/inventory
```

- Browser flows: none of its own. The purchasing flows in
  `e2e/ui/purchasing/` receive an order. They are run by hand, not in CI, so
  a rule proven only there can break unseen.
- What a test can make and do (`receipt.post()`):
  `e2e/ui/records/inventory/`. These are the module's verbs.
- The goods-in inspection hold is tested with quality:
  `e2e/database/quality/inspection-hold.test.ts` and its siblings, and
  `e2e/database/sql/inspection-hold.test.sql`.
- More rules of this module live in
  `e2e/database/sql/non-nettable-storage.test.sql`,
  `e2e/database/sql/kanban-replenishment-level.test.sql`,
  `e2e/database/sql/item-tracking-type-change.test.sql`,
  `e2e/database/platform/service-fn-guards.test.ts` (warehouse transfers),
  `e2e/database/projects/post-project-stock-transfer.test.ts`,
  `e2e/database/production/traveler-print-claim.test.ts` and
  `packages/ee/src/rules/storage/context.test.ts`.

Write a title as the rule ("a pick larger than what the bin holds is
refused"), never as the mechanism.

## Rules no test proves yet

The code states these. Add the test before you rely on one, then delete its
line here.

- A picking list with no line to pick is not written, and a release picking
  list leaves out parts made in-house (`generatePickingList`,
  `NO_MATERIALS_TO_PICK`, `excludeMadeParts`).
- Reopening a closed picking list or a Completed stock transfer needs the
  inventory delete permission (`setPickingListStatus`,
  `setStockTransferStatus`).
- A traveler print failure never fails the pick or the status change
  (`printTravelersOnStart`).
- Put Away needs a Posted receipt and refuses when nothing is ready
  (`createReceiptPutAway`).
- A warehouse transfer's lines change only while it is Draft
  (`createWarehouseTransferLine`, `updateWarehouseTransferLine`).
- A storage type in use is deleted only with `cascade`, and a storage unit
  with nested units too (`deleteStorageTypeWithCascade`, `removeStorageUnit`).
- A serial taken off a receipt is deleted only when it has no stock history;
  else it only loses its receipt link (`releaseReceiptSerialEntities`).
- A force delete adjusts out a purchase order receipt whose void refuses
  because its stock moved (`reverseReceiptsByAdjustment`).

## Where to start reading

- Any manual quantity change: `adjustInventory`, then the posting
  `postInventoryAdjustment`.
- Receiving and its void: `postReceipt`, `voidReceipt`.
- Shipping: `postShipment`.
- Every pick of a stock transfer: `postStockTransfer`.
- Posting a count: `planInventoryCountPost`, then `postInventoryCount`.
- Picking lists: `generatePickingList`.

## Domain terms

- **Storage unit** — a bin, shelf, rack or zone in a location; a tree through
  `parentId`. The name in code is `storageUnit`, never "shelf".
- **Item ledger** — `itemLedger`, the append-only log of every movement.
  On-hand is derived from it into `itemStockQuantities`.
- **On-hand** — excludes tracked stock whose status is Rejected.
  `quantityNonNettable` is the part in non-nettable units; planning subtracts
  it.
- **Stock owner (stripe)** — `projectId` on a ledger row names the project
  that owns the stock. NULL is unassigned stock; `itemStockQuantities` keys
  it as an empty string.
- **Tracked entity** — one serial unit or one batch (`trackedEntity`). Its
  `readableId` is the serial or batch number. Scrapped can be undone by an
  unscrap adjustment.
- **Stock transfer or warehouse transfer** — a stock transfer moves between
  storage units of one location; a warehouse transfer moves between
  locations. A stock transfer with `receiptId` is a Put Away; one with
  `kanbanId` is a kanban refill.
- **Inspection hold** — a received line whose part has a Receipt inspection
  plan sits in the location's `inspectionStorageUnitId` until its lot is
  decided. Held stock does not move.
- **Blocking rule** — a storage rule that blocks is data, not an error: the
  operation returns `violations` and `ruleNames` and changes nothing. The
  caller sends `acknowledged` again to pass a warning.
- **Correction** — a posted movement is never edited. `correctStockMovement`
  books one opposite movement linked by `correctionOfItemLedgerId`.
- **Rental receipt or shipment** — its units are fixed assets
  (`receiptFixedAssetLine`, `shipmentFixedAssetLine`). It writes no
  `itemLedger` row.

## Never

- Insert into `itemLedger` or write `itemStockQuantities` from app code. Use
  the operation for the movement.
- Sum ledger rows for a current quantity. Use `getInventoryItems`.
- Read or write `enforcementRule` without its `family`: sales rules share
  the table.
- Build a second violation dialog. Use `useRuleViolations` and
  `RuleViolationModal`.
- Change `apps/erp/app/modules/inventory/ui/StorageRules/` in a way that
  breaks sales rules: the sales module imports those components.

## How it connects

- **purchasing** — a receipt restates the order's received quantities and
  status; its void and force delete restate them back.
- **sales** — shipments fulfil sales order lines; return orders and rental
  agreements ship and receive here.
- **production** — picking lists feed jobs; a job's completion and its
  material issues post stock movements.
- **quality** — a receipt opens inspection lots; a lot's decision releases
  or rejects held stock.
- **accounting** — receipts, shipments and adjustments post journals; a
  serial unit can leave stock as a fixed asset and come back.
- **items** — the item's tracking type (Inventory, Serial, Batch,
  Non-Inventory) decides how each posting tracks it.
- **projects** — project stock is a stripe of the same ledger.
- **service** — an RMA line returned for service receives with no ledger row
  and opens a service job.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Code map, RPCs, project stock, non-nettable storage:
  `apps/erp/app/modules/inventory/docs/inventory-system.md`
- Inspection hold: `apps/erp/app/modules/quality/docs/inspection-system.md`
- Lineage graph: `apps/erp/app/modules/inventory/docs/traceability-model.md`
- Kanbans: `apps/erp/app/modules/inventory/docs/kanban-system.md`
- Counting tracked units:
  `.ai/specs/2026-10-30-inventory-count-tracked-units.md`

## Feature guides

Read the one for the feature you change. Each sits beside its code.

- `apps/erp/app/modules/inventory/docs/inventory-system.md`: Inventory System
- `apps/erp/app/modules/inventory/docs/kanban-system.md`: Kanban System
- `apps/erp/app/modules/inventory/docs/shipments-receipts-ui-patterns.md`: Shipments and Receipts
- `apps/erp/app/modules/inventory/docs/traceability-model.md`: Traceability Model

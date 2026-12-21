# Inventory Module

Stock by location and storage unit: receipts, shipments, stock and warehouse transfers, picking lists, kanbans, inventory counts, serial and batch tracking, traceability, and storage rules.

## The rules are the test titles

```bash
# Integration tests: run on every pull request
cd tests && pnpm exec vitest list integration/inventory
# Unit tests beside the code
cd apps/erp && pnpm exec vitest list app/modules/inventory
```

- Browser flows: `tests/e2e/inventory/`. The purchasing flows in `tests/e2e/purchasing/` receive an order. They run in CI only on demand (a `/e2e` comment), not on every pull request, so a rule proven only there can break unseen.
- What a test can make and do (`receipt.post()`): `tests/e2e/records/inventory/`. These are the module's verbs.
- The goods-in inspection hold is tested with quality: `tests/integration/quality/inspection-hold.test.ts` and its siblings, and `tests/integration/sql/inspection-hold.test.sql`.
- More rules of this module live in `tests/integration/sql/non-nettable-storage.test.sql`, `tests/integration/sql/kanban-replenishment-level.test.sql`, `tests/integration/sql/item-tracking-type-change.test.sql`, `tests/integration/platform/service-fn-guards.test.ts` (warehouse transfers), `tests/integration/projects/post-project-stock-transfer.test.ts`, `tests/integration/production/traveler-print-claim.test.ts` and `packages/ee/src/rules/storage/context.test.ts`.

## Rules no test proves yet

- A picking list with no line to pick is not written, and a release picking list leaves out parts made in-house unless `companySettings.pickMadePartsOnRelease` is on (`generatePickingList`, `NO_MATERIALS_TO_PICK`, `excludeMadeParts`).
- Reopening a closed picking list or a Completed stock transfer needs the inventory delete permission (`setPickingListStatus`, `setStockTransferStatus`).
- A traveler print failure never fails the pick or the status change (`printTravelersOnStart`).
- Put Away needs a Posted receipt and refuses when nothing is ready (`createReceiptPutAway`).
- A warehouse transfer's lines change only while it is Draft (`createWarehouseTransferLine`, `updateWarehouseTransferLine`).
- A storage type in use is deleted only with `cascade`, and a storage unit with nested units too (`deleteStorageTypeWithCascade`, `removeStorageUnit`).
- A force delete adjusts out a purchase order receipt whose void refuses because its stock moved (`reverseReceiptsByAdjustment`).

## Where to start reading

- Any manual quantity change: `adjustInventory` (`inventory.server.ts`), then the posting `postInventoryAdjustment` (`inventory.service.ts`).
- Receiving and its void: `postReceipt`, `voidReceipt` (`inventory.server.ts`). A line whose item has an active default storage unit there needs one: `refuseReceiptLinesWithoutDefaultBin`.
- Shipping and its cost reversal — `postShipment` (`inventory.service.ts`).
- Every pick of a stock transfer: `postStockTransfer` (`inventory.service.ts`).
- Posting a count: `planInventoryCountPost` (`inventory.service.ts`), then `postInventoryCount` (`inventory.server.ts`).
- Picking lists: `generatePickingList` (`inventory.server.ts`).
- Delivering a material request from a bin, closing, dismissing or cancelling it: `resolveMaterialRequest`, `dismissMaterialRequest`, `cancelMaterialRequest` (`inventory.server.ts`). The delivery is the `resolveMaterialRequest` posting in `issueMaterial` (`inventory.service.ts`). A serial or batch part is delivered as scanned lots (`trackedEntities`), consumed into the request's unit by `deliverMaterialRequestLots`.
- Reading material requests back (what the line asks for, and which parts the BOM lacks): `getMaterialRequests` lists the `materialRequests` view; `getMaterialRequestSummary` counts by the part being built and the item asked for, in `get_material_request_summary`. A request with an item and no `jobMaterialId` is off the BOM. Tests: `tests/integration/inventory/material-request-reads.test.ts`.

## Domain terms

- Storage unit — a bin, shelf, rack or zone in a location; a tree through `parentId`. The name in code is `storageUnit`, never "shelf".
- Item ledger — `itemLedger`, the append-only log of every movement. On-hand is derived from it into `itemStockQuantities`.
- On-hand — excludes tracked stock whose status is Rejected. `quantityNonNettable` is the part in non-nettable units; planning subtracts it.
- Stock owner (stripe) — `projectId` on a ledger row names the project that owns the stock. NULL is unassigned stock; `itemStockQuantities` keys it as an empty string.
- Tracked entity — one serial unit or one batch (`trackedEntity`). Its `readableId` is the serial or batch number. Scrapped can be undone by an unscrap adjustment.
- Stock transfer or warehouse transfer — a stock transfer moves between storage units of one location; a warehouse transfer moves between locations. A stock transfer with `receiptId` is a Put Away; one with `kanbanId` is a kanban refill.
- Inspection hold — a received line whose part has a Receipt inspection plan sits in the location's `inspectionStorageUnitId` until its lot is decided. Held stock does not move.
- Blocking rule — a storage rule that blocks is data, not an error: the operation returns `violations` and `ruleNames` and changes nothing. The caller sends `acknowledged` again to pass a warning.
- Correction — a posted movement is never edited. `correctStockMovement` books one opposite movement linked by `correctionOfItemLedgerId`.
- Rental receipt or shipment — its units are fixed assets (`receiptFixedAssetLine`, `shipmentFixedAssetLine`). It writes no `itemLedger` row.

## Never

- Insert into `itemLedger` or write `itemStockQuantities` from app code. Use the operation for the movement.
- Sum ledger rows for a current quantity. Use `getInventoryItems`. Stock per bin is the exception: `itemStockQuantities` keys by location only, so `get_material_request_bins` sums the ledger by bin.
- Read or write `enforcementRule` without its `family`: sales rules share the table.
- Build a second violation dialog. Use `useRuleViolations` and `RuleViolationModal`.
- Change `apps/erp/app/modules/inventory/ui/StorageRules/` in a way that breaks sales rules: the sales module imports those components.

## How it connects

- purchasing — a receipt restates the order's received quantities and status; its void and force delete restate them back.
- sales — shipments fulfil sales order lines; return orders and rental agreements ship and receive here.
- production — picking lists feed jobs; a job's completion and its material issues post stock movements.
- quality — a receipt opens inspection lots; a lot's decision releases or rejects held stock.
- accounting — receipts, shipments and adjustments post journals; a serial unit can leave stock as a fixed asset and come back.
- items — the item's tracking type (Inventory, Serial, Batch, Non-Inventory) decides how each posting tracks it.
- projects — project stock is a stripe of the same ledger.
- service — an RMA line returned for service receives with no ledger row and opens a service job.

## Typecheck

```bash
pnpm exec turbo run typecheck --filter=erp
```

## Design records

- Code map, RPCs, project stock, non-nettable storage: `apps/erp/app/modules/inventory/docs/inventory-system.md`
- Inspection hold: `apps/erp/app/modules/quality/docs/inspection-system.md`
- Lineage graph: `apps/erp/app/modules/inventory/docs/traceability-model.md`
- Kanbans: `apps/erp/app/modules/inventory/docs/kanban-system.md`
- Counting tracked units: `.ai/specs/implemented/2026-10-30-inventory-count-tracked-units.md`

## Feature guides

- `apps/erp/app/modules/inventory/docs/inventory-system.md`: Inventory System
- `apps/erp/app/modules/inventory/docs/kanban-system.md`: Kanban System
- `apps/erp/app/modules/inventory/docs/shipments-receipts-ui-patterns.md`: Shipments and Receipts
- `apps/erp/app/modules/inventory/docs/traceability-model.md`: Traceability Model

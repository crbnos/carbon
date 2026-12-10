# Inventory Module

## Rules no test proves yet

- A picking list with no line to pick is not written, and a release picking list leaves out parts made in-house unless `companySettings.pickMadePartsOnRelease` is on (`generatePickingList`, `NO_MATERIALS_TO_PICK`, `excludeMadeParts`).
- Reopening a closed picking list or a Completed stock transfer needs the inventory delete permission (`setPickingListStatus`, `setStockTransferStatus`).
- A traveler print failure never fails the pick or the status change (`printTravelersOnStart`).

## Domain terms

- Storage unit — a bin, shelf, rack or zone in a location; a tree through `parentId`. The name in code is `storageUnit`, never "shelf".
- Item ledger — `itemLedger`, the append-only log of every movement. On-hand is derived from it into `itemStockQuantities`.
- On-hand — excludes tracked stock whose status is Rejected. `quantityNonNettable` is the part in non-nettable units; planning subtracts it.
- Stock owner (stripe) — `projectId` on a ledger row names the project that owns the stock. NULL is unassigned stock; `itemStockQuantities` keys it as an empty string.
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

## Feature guides

- `apps/erp/app/modules/inventory/docs/inventory-system.md`: Inventory System
- `apps/erp/app/modules/inventory/docs/kanban-system.md`: Kanban System
- `apps/erp/app/modules/inventory/docs/shipments-receipts-ui-patterns.md`: Shipments and Receipts
- `apps/erp/app/modules/inventory/docs/traceability-model.md`: Traceability Model

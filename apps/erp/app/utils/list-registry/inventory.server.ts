// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { storageTypesGate } from "~/modules/inventory/inventory.models";
import {
  getBatchPropertyColumns,
  getInventoryCounts,
  getPickingLists,
  getReceipts,
  getShipments,
  getShippingMethods,
  getStockMovements,
  getStorageTypes,
  getTrackedEntities,
  getWarehouseTransfers,
  INVENTORY_COUNTS_PAGING,
  PICKING_LISTS_PAGING,
  RECEIPTS_PAGING,
  SHIPMENTS_PAGING,
  SHIPPING_METHODS_PAGING,
  STOCK_MOVEMENTS_PAGING,
  STORAGE_TYPES_PAGING,
  TRACKED_ENTITIES_PAGING,
  WAREHOUSE_TRANSFERS_PAGING
} from "~/modules/inventory/inventory.service";
import { batchPropertyExportValue } from "~/modules/inventory/inventory.utils";
import type { ListDefinition, ListRowsContext } from "./index.server";
import { searchList } from "./index.server";

// The inventory lists. Each entry follows `sales.server.ts`. The quantities,
// kanbans, stock transfers and storage units lists have no entry: their
// loaders read the location from the user's defaults, which a registry query
// cannot see.

export const inventoryCountsList = searchList({
  key: "inventory-counts",
  gate: Permissions.Inventory.InventoryCount.View,
  paging: INVENTORY_COUNTS_PAGING,
  service: getInventoryCounts
});

export const pickingListsList = searchList({
  key: "picking-lists",
  gate: Permissions.Inventory.PickingLists.View,
  paging: PICKING_LISTS_PAGING,
  service: getPickingLists,
  params: { status: "status", assignee: "assignee", locationId: () => null },
  exportValues: {
    assignee: (row) => row.assigneeName,
    location: (row) => row.locationName
  }
});

export const receiptsList = searchList({
  key: "receipts",
  gate: Permissions.Inventory.Receipts.View,
  paging: RECEIPTS_PAGING,
  service: getReceipts
});

export const shipmentsList = searchList({
  key: "shipments",
  gate: Permissions.Inventory.Shipments.View,
  paging: SHIPMENTS_PAGING,
  service: getShipments
});

export const shippingMethodsList = searchList({
  key: "shipping-methods",
  gate: Permissions.Inventory.ShippingMethods.View,
  paging: SHIPPING_METHODS_PAGING,
  service: getShippingMethods
});

export const stockMovementsList = searchList({
  key: "stock-movements",
  gate: Permissions.Inventory.Movements.View,
  paging: STOCK_MOVEMENTS_PAGING,
  service: getStockMovements,
  exportValues: {
    itemName: (row) => row.itemDescription ?? null,
    isCorrection: (row) => row.correctionOfItemLedgerId ?? ""
  }
});

export const storageTypesList = searchList({
  key: "storage-types",
  gate: storageTypesGate("View"),
  paging: STORAGE_TYPES_PAGING,
  service: getStorageTypes,
  // The column is "Non-nettable".
  exportValues: { nettable: (row) => !row.nettable }
});

type TrackedEntityRow = NonNullable<
  Awaited<ReturnType<typeof getTrackedEntities>>["data"]
>[number];

/**
 * Each row's batch property values under their column keys
 * (`property.<label slug>`), as the columns' `meta.exportValue` computes
 * them. The columns are the company's own, so they cannot be a static
 * `exportValues` entry; the background export writes `row[key]`.
 */
async function withBatchPropertyValues(
  rows: TrackedEntityRow[],
  { client, companyId }: ListRowsContext
): Promise<TrackedEntityRow[]> {
  if (rows.length === 0) return rows;
  const columns = await getBatchPropertyColumns(client, companyId);
  if (columns.error) throw columns.error;
  if (columns.data.length === 0) return rows;
  return rows.map((row) => ({
    ...row,
    ...Object.fromEntries(
      columns.data.map((column) => [
        column.key,
        batchPropertyExportValue(column, row)
      ])
    )
  }));
}

export const trackedEntitiesList = searchList({
  key: "tracked-entities",
  gate: Permissions.Inventory.TrackedEntities.View,
  paging: TRACKED_ENTITIES_PAGING,
  service: getTrackedEntities,
  rows: withBatchPropertyValues,
  // The Entity column shows the item's number, not its name.
  exportNames: { itemId: "item" }
});

export const warehouseTransfersList = searchList({
  key: "warehouse-transfers",
  gate: Permissions.Inventory.WarehouseTransfers.View,
  paging: WAREHOUSE_TRANSFERS_PAGING,
  service: getWarehouseTransfers
});

export const inventoryLists: Record<string, ListDefinition> = {
  [inventoryCountsList.key]: inventoryCountsList,
  [pickingListsList.key]: pickingListsList,
  [receiptsList.key]: receiptsList,
  [shipmentsList.key]: shipmentsList,
  [shippingMethodsList.key]: shippingMethodsList,
  [stockMovementsList.key]: stockMovementsList,
  [storageTypesList.key]: storageTypesList,
  [trackedEntitiesList.key]: trackedEntitiesList,
  [warehouseTransfersList.key]: warehouseTransfersList
};

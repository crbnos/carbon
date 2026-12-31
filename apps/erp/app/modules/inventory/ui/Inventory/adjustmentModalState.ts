// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/** The adjustment modal's state, as `InventoryStorageUnits` holds it (#310). */
export type AdjustmentModalState = {
  quantity: number;
  selectedStorageUnitId: string | null;
  selectedTrackedEntityId: string | null;
  selectedReadableId: string | null;
  selectedProjectId: string | null;
  isEditingRow: boolean;
  adjustmentType: string;
};

/**
 * A fresh modal: what the component starts with, and what it resets to when
 * the route shows another item. A batch-tracked item can leave an editing
 * session behind (a tracked-entity row was picked); without the reset, the
 * next plain-inventory item inherits it — `isEditing` stays true off the
 * stale `selectedTrackedEntityId`, the storage-unit field locks, and the
 * stale id reaches the submit.
 */
export function adjustmentModalDefaults(): AdjustmentModalState {
  return {
    quantity: 1,
    selectedStorageUnitId: null,
    selectedTrackedEntityId: null,
    selectedReadableId: null,
    selectedProjectId: null,
    isEditingRow: false,
    adjustmentType: "Set Quantity"
  };
}

/** The modal's state after `openAdjustmentModal` opens it for a row, or a blank entry. */
export function adjustmentModalStateForOpen(
  params: {
    storageUnitId?: string;
    trackedEntityId?: string;
    readableId?: string;
    currentQuantity?: number;
    projectId?: string | null;
  },
  { isSerial }: { isSerial: boolean }
): AdjustmentModalState {
  return {
    ...adjustmentModalDefaults(),
    quantity: params.currentQuantity ?? 1,
    selectedStorageUnitId: params.storageUnitId || null,
    selectedTrackedEntityId: params.trackedEntityId || null,
    selectedReadableId: params.readableId || null,
    selectedProjectId: params.projectId ?? null,
    isEditingRow: params.storageUnitId !== undefined,
    // A new serial adjustment has no "Set Quantity" option (see the options
    // list in the modal), so default it to a valid choice instead of an
    // unselectable one.
    adjustmentType:
      isSerial && !params.trackedEntityId ? "Positive Adjmt." : "Set Quantity"
  };
}

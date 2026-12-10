// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The required-scan rules: which serial and batch materials must be issued
// before an operation records output. Shared by the MES and the ERP.

import { round } from "@carbon/database/precision";

export type RequiredScanMaterial = {
  id: string | null;
  jobMakeMethodId: string | null;
  jobOperationId: string | null;
  requiresSerialTracking: boolean | null;
  requiresBatchTracking: boolean | null;
  quantity: number | null;
  quantityIssued: number | null;
};

/**
 * The serial and batch materials an operation consumes that are not yet
 * issued for the units it will have completed. A material with no
 * operation is consumed at the first open operation of its make method.
 */
export function unissuedTrackedMaterials<T extends RequiredScanMaterial>(args: {
  materials: T[];
  operationId: string;
  jobMakeMethodId: string;
  isFirstOpenOperation: boolean;
  unitsAfterCompletion: number;
}): T[] {
  const {
    materials,
    operationId,
    jobMakeMethodId,
    isFirstOpenOperation,
    unitsAfterCompletion
  } = args;

  return materials.filter((material) => {
    if (!material.requiresSerialTracking && !material.requiresBatchTracking) {
      return false;
    }
    if (material.jobMakeMethodId !== jobMakeMethodId) return false;

    const consumedHere =
      material.jobOperationId === operationId ||
      (material.jobOperationId === null && isFirstOpenOperation);
    if (!consumedHere) return false;

    // At the internal quantity scale: 0.1 × 3 units is 0.30000000000000004
    // in floating point, which would refuse a fully issued 0.3.
    return (
      round(material.quantityIssued ?? 0) <
      round((material.quantity ?? 0) * unitsAfterCompletion)
    );
  });
}

export function requiredScanMessage(
  rows: { itemReadableId: string; issued: number; required: number }[]
): string | null {
  if (rows.length === 0) return null;
  return `Scan in these parts first: ${rows
    .map((row) => `${row.itemReadableId} (${row.issued} of ${row.required})`)
    .join(", ")}`;
}

/**
 * The first open operation of each make method: the lowest `order`, then the
 * lowest id. `operations` are the open (not Done or Canceled) operations of
 * the make methods. A material with no operation is consumed there, where
 * `generatePickingList` stages it and `get_line_feed_shortages` counts it.
 */
export function firstOpenOperationIds(
  operations: { id: string; jobMakeMethodId: string | null; order: number }[]
): Set<string> {
  const first = new Map<string, (typeof operations)[number]>();
  for (const operation of operations) {
    if (!operation.jobMakeMethodId) continue;
    const current = first.get(operation.jobMakeMethodId);
    if (
      !current ||
      operation.order < current.order ||
      (operation.order === current.order && operation.id < current.id)
    ) {
      first.set(operation.jobMakeMethodId, operation);
    }
  }
  return new Set([...first.values()].map((operation) => operation.id));
}

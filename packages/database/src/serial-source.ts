// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Pure rules for component serial-source pack-out.
// Shared across items, production, inventory, quality and MES without pulling in pg.

export const TERMINAL_OUTSIDE_PROCESSING_ERROR =
  "Serial-source pack-out is not supported when the final operation is Outside Processing. Change the routing or uncheck serial source.";

export type MethodRoutingOperation = {
  id?: string;
  order: number | null;
  operationOrder: string | null;
  operationType: string | null;
  methodCorrectionId?: string | null;
};

/**
 * Returns true if the final operation group of a method routing (ordered by
 * `order`, grouped by "With Previous" / "After Previous") contains an Outside
 * Processing operation. Correction operations are excluded.
 */
export function methodHasTerminalOutsideProcessing(
  operations: readonly MethodRoutingOperation[]
): boolean {
  const main = operations
    .filter((op) => op.methodCorrectionId == null)
    .slice()
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  if (main.length === 0) return false;

  // Walk from the end: the last operation and any immediately preceding
  // operations chained into the same group via "With Previous" are terminal.
  const groups: MethodRoutingOperation[][] = [];
  for (let i = 0; i < main.length; i++) {
    const op = main[i]!;
    if (i > 0 && op.operationOrder === "With Previous") {
      groups[groups.length - 1]!.push(op);
    } else {
      groups.push([op]);
    }
  }
  const terminal = groups[groups.length - 1] ?? [];
  return terminal.some((op) => op.operationType === "Outside Processing");
}

export type JobRoutingOperation = {
  id: string;
  operationType: string | null;
  reworkId?: string | null;
  status?: string | null;
};

export type JobRoutingDependency = {
  operationId: string;
  dependsOnId: string;
};

/**
 * Returns true if any non-canceled terminal root operation of a job routing is
 * Outside Processing.
 */
export function jobHasTerminalOutsideProcessing(
  operations: readonly JobRoutingOperation[],
  dependencies: readonly JobRoutingDependency[]
): boolean {
  const active = operations.filter((op) => op.status !== "Canceled");
  if (active.length === 0) return false;
  const activeById = new Map(active.map((op) => [op.id, op]));
  const hasSameBranchChild = new Set<string>();
  for (const dep of dependencies) {
    const parent = activeById.get(dep.dependsOnId);
    const child = activeById.get(dep.operationId);
    if (!parent || !child) continue;
    if ((parent.reworkId ?? null) === (child.reworkId ?? null)) {
      hasSameBranchChild.add(parent.id);
    }
  }
  return active.some(
    (op) =>
      !hasSameBranchChild.has(op.id) &&
      op.operationType === "Outside Processing"
  );
}

export type SerialSourceMaterialCandidate = {
  parentItemId: string;
  parentItemTrackingType: string | null | undefined;
  componentItemId: string | null | undefined;
  componentItemTrackingType: string | null | undefined;
  sourcingType: string | null | undefined;
  methodType: string | null | undefined;
  /** Effective quantity in component inventory UoM (after conversion/substitution). */
  effectiveQuantity: number;
  methodCorrectionId?: string | null;
  isConsumeToProject?: boolean;
  hasFixedAssetTarget?: boolean;
  hasTerminalOutsideProcessing?: boolean;
};

/**
 * Validates whether a BOM/job material line may carry `isSerialSource = true`.
 * Returns an actionable refusal string or null when valid.
 */
export function serialSourceMaterialError(
  candidate: SerialSourceMaterialCandidate
): string | null {
  if (candidate.methodCorrectionId) {
    return "A method correction material cannot be marked as the serial source.";
  }
  if (candidate.isConsumeToProject || candidate.hasFixedAssetTarget) {
    return "Serial-source pack-out is only supported for stock production jobs.";
  }
  if (candidate.parentItemTrackingType !== "Serial") {
    return "The finished item must be Serial tracked to use a component's serial number.";
  }
  if (!candidate.componentItemId) {
    return "Select a component item before marking it as the serial source.";
  }
  if (candidate.componentItemId === candidate.parentItemId) {
    return "The serial source component must be a different item from the finished unit.";
  }
  if (candidate.componentItemTrackingType !== "Serial") {
    return "The serial source component must be Serial tracked.";
  }
  if (candidate.sourcingType !== "Specified") {
    return "The serial source component must have Specified sourcing.";
  }
  if (candidate.methodType !== "Pull from Inventory") {
    return "The serial source component must use Pull from Inventory.";
  }
  if (
    !Number.isFinite(candidate.effectiveQuantity) ||
    candidate.effectiveQuantity !== 1
  ) {
    return "The serial source component must have an effective quantity of 1 per finished unit.";
  }
  if (candidate.hasTerminalOutsideProcessing) {
    return TERMINAL_OUTSIDE_PROCESSING_ERROR;
  }
  return null;
}

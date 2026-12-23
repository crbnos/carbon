// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * What one unit of an assembly has of a part: the per-unit requirement, what
 * is issued to this unit, and whether that covers it. Assembly builds one unit
 * at a time, so the requirement is the per-unit quantity, never the job's.
 *
 * - `issuedOverride` wins: a loose part is backflushed when the unit's step
 *   that owns it is recorded, so the host passes that step's state.
 * - `issuedIsPerUnit`: the host's issued quantity is already this unit's (a
 *   tracked part on a serial or batch parent).
 * - Otherwise the issued quantity is the job's: this unit's share assumes each
 *   earlier unit took its own quantity. A part added on the floor (required
 *   0) shows its whole issued quantity.
 */
export function issuedForUnit(
  material: {
    quantity?: number | null;
    estimatedQuantity?: number | null;
    quantityIssued?: number | null;
  },
  {
    unitIndex,
    issuedIsPerUnit,
    issuedOverride
  }: {
    unitIndex: number;
    issuedIsPerUnit: boolean;
    issuedOverride?: number;
  }
): { required: number; issued: number; fullyIssued: boolean } {
  const required = material.quantity ?? material.estimatedQuantity ?? 0;
  const totalIssued = material.quantityIssued ?? 0;
  const issued =
    issuedOverride !== undefined
      ? issuedOverride
      : issuedIsPerUnit
        ? totalIssued
        : required === 0
          ? totalIssued
          : Math.min(required, Math.max(0, totalIssued - unitIndex * required));
  return { required, issued, fullyIssued: required > 0 && issued >= required };
}

/** One entry of the assembly steps bar: a step, or a sub-assembly holding its steps. */
export type AssemblyBarItem =
  | { kind: "step"; index: number }
  | { kind: "subAssembly"; headerId: string; indices: number[] };

/**
 * The steps bar's entries, in step order. A step whose sub-assembly header is
 * known joins that sub-assembly's entry, which sits where its first step is;
 * the rest are entries of their own.
 */
export function assemblyBarItems<S>(
  steps: readonly S[],
  headerOf: (step: S) => string | null
): AssemblyBarItem[] {
  const items: AssemblyBarItem[] = [];
  const groups = new Map<
    string,
    Extract<AssemblyBarItem, { kind: "subAssembly" }>
  >();
  steps.forEach((step, index) => {
    const headerId = headerOf(step);
    if (!headerId) {
      items.push({ kind: "step", index });
      return;
    }
    let group = groups.get(headerId);
    if (!group) {
      group = { kind: "subAssembly", headerId, indices: [] };
      groups.set(headerId, group);
      items.push(group);
    }
    group.indices.push(index);
  });
  return items;
}

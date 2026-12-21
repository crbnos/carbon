// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { JobMaterial } from "#/services/types";

/** Untracked stock issues directly, tracked stock by scan; Make to Order has neither. */
export type MaterialIssue = "direct" | "scan" | null;

/** How a material is issued, if at all. A hint: the server decides. */
export function issueOf(material: JobMaterial): MaterialIssue {
  if (material.requiresBatchTracking || material.requiresSerialTracking) {
    return "scan";
  }
  return material.methodType !== "Make to Order" &&
    material.requiresBatchTracking === false &&
    material.requiresSerialTracking === false
    ? "direct"
    : null;
}

/**
 * A hint only: the server lists what can actually be scrapped (the part
 * itself when untracked, or the parts inside a kit). A tracked material is
 * scrapped by the serial or batch issued to it, so it needs one issued.
 */
export function canScrapParts(material: JobMaterial) {
  if (material.methodType !== "Pull from Inventory") return false;
  return issueOf(material) === "scan"
    ? (material.quantityIssued ?? 0) > 0
    : true;
}

/**
 * The job's material for a mentioned item: this operation's own first, as the
 * materials table fades the rest.
 */
export function materialForItem(
  materials: JobMaterial[],
  itemId: string,
  operationId: string
): JobMaterial | null {
  let fallback: JobMaterial | null = null;
  for (const material of materials) {
    if (material.itemId !== itemId) continue;
    if (material.jobOperationId === operationId) return material;
    fallback ??= material;
  }
  return fallback;
}

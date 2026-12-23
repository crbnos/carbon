// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The consumption facts of one method or job material line: where it comes
// from, how it is tracked, and how and where the shop floor consumes it.
// Pure, so the method editor shows what the floor does.

export type ConsumptionLine = {
  itemType: string;
  methodType: string;
  /** Null reads as "Inventory". */
  itemTrackingType: string | null;
  kit: boolean;
  storageUnitIds: string[];
  operationId: string | null;
};

export type MaterialConsumption = {
  source:
    | { type: "pick"; storageUnitIds: string[] }
    | { type: "buy" }
    | { type: "make"; issuesPartsHere: boolean };
  tracking: "Serial" | "Batch" | "Inventory" | "Non-Inventory";
  consumption:
    | { type: "scan" }
    | { type: "backflush" }
    | { type: "made" }
    | { type: "noStock" }
    | { type: "notIssued" };
  /** The operation that consumes it; `byDefault` when the line names none. */
  at: { operationId: string; byDefault: boolean } | null;
};

const issuedItemTypes = new Set(["Material", "Part", "Consumable"]);

function trackingOf(line: ConsumptionLine): MaterialConsumption["tracking"] {
  switch (line.itemTrackingType) {
    case "Serial":
    case "Batch":
    case "Non-Inventory":
      return line.itemTrackingType;
    default:
      return "Inventory";
  }
}

/**
 * The facts of one material line. It must agree with the floor:
 * `backflush_job_materials` (migration
 * 20261202123102_job-ledger-rows-on-the-company-day.sql) skips other item
 * types and Make to Order lines and marks Non-Inventory issued without stock;
 * `unissuedTrackedMaterials` (`required-scans.ts`) holds output until a
 * Serial or Batch line is scanned. A line with no operation is consumed at
 * the first operation of its make method (`firstOpenOperationIds`).
 */
export function materialConsumption(
  line: ConsumptionLine,
  firstOperationId: string | null
): MaterialConsumption {
  const tracking = trackingOf(line);
  return {
    source: sourceOf(line),
    tracking,
    consumption: { type: consumptionTypeOf(line, tracking) },
    at: line.operationId
      ? { operationId: line.operationId, byDefault: false }
      : firstOperationId
        ? { operationId: firstOperationId, byDefault: true }
        : null
  };
}

/** True when the floor draws the line without a scan: backflush or no stock. */
export function isBackflushed(line: ConsumptionLine): boolean {
  const type = consumptionTypeOf(line, trackingOf(line));
  return type === "backflush" || type === "noStock";
}

function consumptionTypeOf(
  line: ConsumptionLine,
  tracking: MaterialConsumption["tracking"]
): MaterialConsumption["consumption"]["type"] {
  if (!issuedItemTypes.has(line.itemType)) return "notIssued";
  if (line.methodType === "Make to Order") return "made";
  if (tracking === "Serial" || tracking === "Batch") return "scan";
  if (tracking === "Non-Inventory") return "noStock";
  return "backflush";
}

function sourceOf(line: ConsumptionLine): MaterialConsumption["source"] {
  if (line.methodType === "Make to Order") {
    return { type: "make", issuesPartsHere: line.kit };
  }
  if (line.methodType === "Purchase to Order") return { type: "buy" };
  return { type: "pick", storageUnitIds: line.storageUnitIds };
}

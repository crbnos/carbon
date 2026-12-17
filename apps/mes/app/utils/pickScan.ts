// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { round } from "@carbon/database/precision";

/** One picking list line of the scanned item, as the planner reads it. */
export type PickScanLine = {
  id: string;
  status: string;
  quantityToPick: number;
  quantityPicked: number;
  /** The job's due date (YYYY-MM-DD): the kit needed first is filled first. */
  dueDate: string | null;
  /** The operation's order on its job, for kits due the same day. */
  operationOrder: number | null;
};

export type PickScanTarget = {
  lineId: string;
  outstanding: number;
  /** What the line had picked when planned: the confirm refuses if it moved. */
  picked: number;
};

export type PickScanPlan =
  | { kind: "notOnList" }
  /** Every line of the item is picked, short or cancelled. */
  | { kind: "complete" }
  /** Serial and batch lines are picked by choosing the lot. */
  | { kind: "tracked"; lineId: string }
  | { kind: "pick"; total: number; targets: PickScanTarget[] };

const outstandingOf = (line: PickScanLine) =>
  round(line.quantityToPick - line.quantityPicked);

/** A Short line was settled by the picker; it reopens by an unpick, not a scan. */
const isOpen = (line: PickScanLine) =>
  (line.status === "Pending" || line.status === "Picked") &&
  outstandingOf(line) > 0;

function byPriority(a: PickScanLine, b: PickScanLine) {
  if (a.dueDate !== b.dueDate) {
    if (a.dueDate === null) return 1;
    if (b.dueDate === null) return -1;
    return a.dueDate < b.dueDate ? -1 : 1;
  }
  if (a.operationOrder !== b.operationOrder) {
    if (a.operationOrder === null) return 1;
    if (b.operationOrder === null) return -1;
    return a.operationOrder - b.operationOrder;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/**
 * What one scan of an item asks for: every open line of the item on the list,
 * the kit needed first leading, and the total to take off the shelf.
 */
export function planPickScan(
  lines: PickScanLine[],
  isTracked: boolean
): PickScanPlan {
  if (lines.length === 0) return { kind: "notOnList" };
  const open = lines.filter(isOpen).sort(byPriority);
  if (open.length === 0) return { kind: "complete" };
  if (isTracked) return { kind: "tracked", lineId: open[0]!.id };
  const targets = open.map((line) => ({
    lineId: line.id,
    outstanding: outstandingOf(line),
    picked: line.quantityPicked
  }));
  return {
    kind: "pick",
    total: round(targets.reduce((sum, t) => sum + t.outstanding, 0)),
    targets
  };
}

/**
 * Splits the count the picker took across the plan's targets in priority
 * order: a short shelf leaves the kit needed last waiting. Throws on a count
 * outside (0, total].
 */
export function splitPickScan(
  targets: PickScanTarget[],
  quantity: number
): { lineId: string; quantity: number; expectedPicked: number }[] {
  const total = round(targets.reduce((sum, t) => sum + t.outstanding, 0));
  const count = round(quantity);
  if (!(count > 0) || count > total) {
    throw new RangeError(`Pick ${quantity} is outside 0 to ${total}`);
  }
  const split: { lineId: string; quantity: number; expectedPicked: number }[] =
    [];
  let left = count;
  for (const target of targets) {
    if (left <= 0) break;
    const take = round(Math.min(left, target.outstanding));
    split.push({
      lineId: target.lineId,
      quantity: take,
      expectedPicked: target.picked
    });
    left = round(left - take);
  }
  return split;
}

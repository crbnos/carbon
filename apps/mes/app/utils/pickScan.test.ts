// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { type PickScanLine, planPickScan, splitPickScan } from "./pickScan";

const line = (overrides: Partial<PickScanLine> & { id: string }) => ({
  status: "Pending",
  quantityToPick: 4,
  quantityPicked: 0,
  dueDate: null,
  operationOrder: null,
  ...overrides
});

describe("planPickScan", () => {
  it("is not on the list when no line has the item", () => {
    expect(planPickScan([], false)).toEqual({ kind: "notOnList" });
  });

  it("is complete when every line is picked, short or cancelled", () => {
    expect(
      planPickScan(
        [
          line({ id: "a", status: "Picked", quantityPicked: 4 }),
          line({ id: "b", status: "Short", quantityPicked: 1 }),
          line({ id: "c", status: "Cancelled" })
        ],
        false
      )
    ).toEqual({ kind: "complete" });
  });

  it("orders kits by due date, then operation order, then id; undated last", () => {
    const plan = planPickScan(
      [
        line({ id: "undated", operationOrder: 1 }),
        line({ id: "late", dueDate: "2026-12-20", operationOrder: 1 }),
        line({ id: "soon-op2", dueDate: "2026-12-14", operationOrder: 2 }),
        line({ id: "soon-op1", dueDate: "2026-12-14", operationOrder: 1 })
      ],
      false
    );
    expect(plan.kind === "pick" && plan.targets.map((t) => t.lineId)).toEqual([
      "soon-op1",
      "soon-op2",
      "late",
      "undated"
    ]);
  });

  it("asks for what is still owed across kits, including a partly picked one", () => {
    expect(
      planPickScan(
        [
          line({ id: "a", quantityToPick: 4 }),
          line({
            id: "b",
            status: "Picked",
            quantityToPick: 3,
            quantityPicked: 1
          })
        ],
        false
      )
    ).toEqual({
      kind: "pick",
      total: 6,
      targets: [
        { lineId: "a", outstanding: 4, picked: 0 },
        { lineId: "b", outstanding: 2, picked: 1 }
      ]
    });
  });

  it("names the first open line of a tracked item", () => {
    expect(
      planPickScan(
        [
          line({ id: "b", dueDate: "2026-12-20" }),
          line({ id: "a", dueDate: "2026-12-14" })
        ],
        true
      )
    ).toEqual({ kind: "tracked", lineId: "a" });
  });
});

describe("splitPickScan", () => {
  const targets = [
    { lineId: "first", outstanding: 4, picked: 0 },
    { lineId: "second", outstanding: 2, picked: 1 }
  ];

  it("fills every kit when the full total is taken", () => {
    expect(splitPickScan(targets, 6)).toEqual([
      { lineId: "first", quantity: 4, expectedPicked: 0 },
      { lineId: "second", quantity: 2, expectedPicked: 1 }
    ]);
  });

  it("leaves the kit needed last waiting on a short shelf", () => {
    expect(splitPickScan(targets, 5)).toEqual([
      { lineId: "first", quantity: 4, expectedPicked: 0 },
      { lineId: "second", quantity: 1, expectedPicked: 1 }
    ]);
    expect(splitPickScan(targets, 3)).toEqual([
      { lineId: "first", quantity: 3, expectedPicked: 0 }
    ]);
  });

  it("splits fractional quantities without float residue", () => {
    expect(
      splitPickScan(
        [
          { lineId: "a", outstanding: 0.1, picked: 0 },
          { lineId: "b", outstanding: 0.2, picked: 0 }
        ],
        0.3
      )
    ).toEqual([
      { lineId: "a", quantity: 0.1, expectedPicked: 0 },
      { lineId: "b", quantity: 0.2, expectedPicked: 0 }
    ]);
  });

  it("refuses nothing, a negative count, or more than is owed", () => {
    expect(() => splitPickScan(targets, 0)).toThrow(RangeError);
    expect(() => splitPickScan(targets, -1)).toThrow(RangeError);
    expect(() => splitPickScan(targets, 7)).toThrow(RangeError);
  });
});

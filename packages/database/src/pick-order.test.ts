// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  greedyFillAllocation,
  sortLotsByPickMethod,
  unexpiredLots
} from "./pick-order";

const lot = (id: string, availableQuantity: number) => ({
  trackedEntityId: id,
  readableId: id,
  availableQuantity
});

const pick = (id: string, quantity: number) => ({
  trackedEntityId: id,
  readableId: id,
  quantity,
  expirationDate: null,
  storageUnitId: null,
  storageUnitName: null
});

describe("greedyFillAllocation", () => {
  it("stops at a single lot when it covers the quantity", () => {
    const picks = greedyFillAllocation([lot("A", 3), lot("B", 5)], 2);
    expect(picks).toEqual([pick("A", 2)]);
  });

  it("skips lots with no on-hand", () => {
    const picks = greedyFillAllocation([lot("A", 0), lot("B", 2)], 2);
    expect(picks).toEqual([pick("B", 2)]);
  });

  it("rounds the spilled remainder at the persist boundary (0.98 + 0.02)", () => {
    // Raw float would spill round(1 - 0.98) = 0.020000000000000018 onto B.
    const picks = greedyFillAllocation([lot("A", 0.98), lot("B", 5)], 1);
    expect(picks.map((p) => p.quantity)).toEqual([0.98, 0.02]);
  });
});

describe("sortLotsByPickMethod", () => {
  // Two lots whose expiry order is the opposite of their creation order.
  const A = { id: "A", createdAt: "2026-01-01", expirationDate: "2026-12-01" };
  const B = { id: "B", createdAt: "2026-06-01", expirationDate: "2026-08-01" };
  const lots = [A, B];

  const ids = (sorted: Array<{ id: string }>) => sorted.map((l) => l.id);

  it("FEFO / Default: earliest expiry first", () => {
    expect(ids(sortLotsByPickMethod(lots, "FEFO"))).toEqual(["B", "A"]);
    expect(ids(sortLotsByPickMethod(lots, "Default"))).toEqual(["B", "A"]);
  });

  it("FIFO: oldest createdAt first", () => {
    expect(ids(sortLotsByPickMethod(lots, "FIFO"))).toEqual(["A", "B"]);
  });

  it("LIFO: newest createdAt first", () => {
    expect(ids(sortLotsByPickMethod(lots, "LIFO"))).toEqual(["B", "A"]);
  });

  it.each(["Default", "FEFO", "FIFO", "LIFO"] as const)(
    "%s: a lot with no rank key goes last",
    (sortMethod) => {
      const none = { id: "N", createdAt: null, expirationDate: null };
      expect(ids(sortLotsByPickMethod([none, A, B], sortMethod)).at(-1)).toBe(
        "N"
      );
    }
  );

  it("only a split inherits its parent's age when receipts share a batch number", () => {
    // A stock transfer split part of LOT-A off on 2026-07-01, after LOT-B came in.
    const split = {
      id: "A2",
      splitFromEntityId: "A",
      readableId: "LOT-A",
      createdAt: "2026-07-01",
      expirationDate: null
    };
    const parent = { ...A, readableId: "LOT-A" };
    const other = { ...B, readableId: "LOT-B" };
    const receipt = { ...parent, id: "C", createdAt: "2026-07-02" };
    const batches = [other, split, parent, receipt];
    expect(ids(sortLotsByPickMethod(batches, "FIFO"))).toEqual([
      "A",
      "A2",
      "B",
      "C"
    ]);
    expect(ids(sortLotsByPickMethod(batches, "LIFO"))).toEqual([
      "C",
      "B",
      "A",
      "A2"
    ]);
  });

  it("the job's project stock ranks before common stock", () => {
    const common = { ...B, projectId: null };
    const project = { ...A, projectId: "PRJ" };
    expect(
      ids(sortLotsByPickMethod([common, project], "FEFO", ["PRJ", null]))
    ).toEqual(["A", "B"]);
  });

  it("lots with the same rank and age rank by id, whatever the input order", () => {
    const X = { id: "X", createdAt: "2026-01-01", expirationDate: null };
    const Y = { id: "Y", createdAt: "2026-01-01", expirationDate: null };
    expect(ids(sortLotsByPickMethod([Y, X], "FEFO"))).toEqual(["X", "Y"]);
    expect(ids(sortLotsByPickMethod([X, Y], "FEFO"))).toEqual(["X", "Y"]);
  });

  it("does not mutate the input array", () => {
    const input = [A, B];
    sortLotsByPickMethod(input, "FIFO");
    expect(input).toEqual([A, B]);
  });
});

describe("unexpiredLots", () => {
  it("drops a lot that expired before today and keeps one expiring today", () => {
    const lots = [
      { id: "X", expirationDate: "2026-12-31" },
      { id: "T", expirationDate: "2027-01-01" },
      { id: "N", expirationDate: null }
    ];
    expect(unexpiredLots(lots, "2027-01-01").map((lot) => lot.id)).toEqual([
      "T",
      "N"
    ]);
  });
});

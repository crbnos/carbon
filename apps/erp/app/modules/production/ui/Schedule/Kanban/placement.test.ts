// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  calculateFractionalPriority,
  comparePriorityThenId,
  createDragOrigin,
  getColumnPlacement,
  getItemPlacement,
  isSamePlacement,
  planColumnReorder,
  resolveInsertionMarker
} from "./placement";

type TestItem = {
  id: string;
  columnId: string;
  priority: number;
  sortId?: string;
};

const item = (id: string, priority: number, columnId = "a"): TestItem => ({
  id,
  columnId,
  priority
});

describe("placement", () => {
  it("sorts equal priorities by id", () => {
    expect(
      [item("b", 1), item("a", 1), item("c", 0)].sort(comparePriorityThenId)
    ).toEqual([item("c", 0), item("a", 1), item("b", 1)]);
  });

  it("ties a batch card by its smallest member id, as the shop floor's Next up does", () => {
    const batch = { ...item("batch:b1", 1), sortId: "op_c" };
    expect([batch, item("op_b", 1)].sort(comparePriorityThenId)).toEqual([
      item("op_b", 1),
      batch
    ]);
  });

  it("calculates a cross-column insertion before the target", () => {
    const origin = createDragOrigin([item("a", 0)], item("a", 0));
    const destination = [item("b", 10, "b"), item("c", 20, "b")];

    const placement = getItemPlacement(
      origin!,
      [item("a", 0), ...destination],
      "b",
      "c"
    );

    expect(placement).toMatchObject({
      columnId: "b",
      priority: 15,
      slot: { previousItemId: "b", nextItemId: "c" }
    });
  });

  it("rejects a populated column with an exact priority collision", () => {
    const origin = createDragOrigin([item("a", 7)], item("a", 7));

    expect(
      getColumnPlacement(
        origin!,
        [item("a", 7), item("b", 0, "b"), item("c", 7, "b")],
        "b"
      )
    ).toBeNull();
  });

  it("does not reuse an earlier card-hover priority for a column fallback", () => {
    const origin = createDragOrigin([item("a", 7)], item("a", 7));
    const items = [item("a", 7), item("b", 0, "b"), item("c", 10, "b")];
    const cardPlacement = getItemPlacement(origin!, items, "b", "c");

    expect(cardPlacement?.priority).toBe(5);
    expect(getColumnPlacement(origin!, items, "b")?.priority).toBe(7);
  });

  it("rejects non-finite inputs and adjacent values without a midpoint", () => {
    expect(calculateFractionalPriority(Number.NaN, 1)).toBeNull();
    expect(calculateFractionalPriority(1, Number.POSITIVE_INFINITY)).toBeNull();
    expect(calculateFractionalPriority(1, 1 + Number.EPSILON)).toBeNull();
  });

  it("treats the original logical slot as a no-op", () => {
    const origin = createDragOrigin(
      [item("a", 0), item("b", 1), item("c", 2)],
      item("b", 1)
    );

    expect(
      isSamePlacement(origin!.placement, {
        columnId: "a",
        priority: 1,
        slot: { index: 1, previousItemId: "a", nextItemId: "c" }
      })
    ).toBe(true);
  });

  it("renumbers an all-equal-priority column so a reorder can land", () => {
    // Every op still at the default priority 1 (scheduler has not sequenced
    // them) — the fractional path finds no gap, so the drop renumbers instead.
    const items = [item("a", 1), item("b", 1), item("c", 1)];
    const origin = createDragOrigin(items, item("a", 1));

    // Drop "a" at the bottom of its own column.
    expect(planColumnReorder(origin!, items, "a", 2)).toEqual([
      { id: "c", priority: 2 },
      { id: "a", priority: 3 }
    ]);

    // Drop "a" between "b" and "c" (order becomes b, a, c).
    expect(planColumnReorder(origin!, items, "a", 1)).toEqual([
      { id: "a", priority: 2 },
      { id: "c", priority: 3 }
    ]);
  });

  it("resolves before and after insertion markers", () => {
    expect(
      resolveInsertionMarker({
        index: 0,
        previousItemId: null,
        nextItemId: "a"
      })
    ).toEqual({ itemId: "a", position: "before" });
    expect(
      resolveInsertionMarker({
        index: 2,
        previousItemId: "b",
        nextItemId: null
      })
    ).toEqual({ itemId: "b", position: "after" });
  });
});

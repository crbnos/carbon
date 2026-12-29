// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  type CurrentPlannedOrder,
  diffPlannedOrders,
  plannedOrderChanges,
  PlannedOrdersChangedError,
  plannedOrdersChangedSince,
  retryOnPlannedOrderChange,
  type StoredPlannedOrder
} from "./planned-order-write";
import {
  type GeneratedPlannedOrder,
  plannedOrderNaturalKey
} from "./planned-orders";

const TRACE = {
  policyName: "Demand-Based Reorder",
  triggerValues: { projectedStock: -10 },
  quantity: 10,
  scrapQuantity: 0,
  explosionQuantity: 10
};

function generated(
  overrides: Partial<GeneratedPlannedOrder> = {}
): GeneratedPlannedOrder {
  const order = {
    itemId: "item-1",
    locationId: "loc-1",
    planningSegmentId: "",
    orderType: "Make" as const,
    quantity: 10,
    scrapQuantity: 0,
    dueDate: "2026-11-20",
    releaseDate: "2026-11-13",
    periodId: "p2",
    splitIndex: 0,
    lowLevelCode: 0,
    supplierId: null,
    quantityTrace: TRACE,
    ...overrides
  };
  return { ...order, naturalKey: plannedOrderNaturalKey(order) };
}

/** A stored Planned row with the values `generated()` would write. */
function stored(
  id: string,
  overrides: Partial<StoredPlannedOrder> = {}
): StoredPlannedOrder {
  const { naturalKey: _key, ...order } = generated();
  return { ...order, id, ...overrides };
}

function diff(
  existing: StoredPlannedOrder[],
  orders: GeneratedPlannedOrder[],
  held: string[] = []
) {
  return diffPlannedOrders({
    existing,
    generated: orders,
    heldPlannedOrderIds: new Set(held)
  });
}

describe("diffPlannedOrders", () => {
  // A held row's values are the plan's input, so it matches nothing.
  it("inserts an order that matches no row or a held one, once per natural key", () => {
    const order = generated();
    expect(diff([stored("plo-held")], [order, order], ["plo-held"])).toEqual({
      inserts: [order],
      updates: [],
      deleteIds: [],
      matchedIds: new Map()
    });
  });

  // Two identical runs write nothing: ids and updatedAt stay.
  it("writes nothing for a matched row whose values did not change", () => {
    const order = generated();
    expect(diff([stored("plo-1")], [order])).toEqual({
      inserts: [],
      updates: [],
      deleteIds: [],
      matchedIds: new Map([[order.naturalKey, "plo-1"]])
    });
  });

  it.each<Partial<GeneratedPlannedOrder>>([
    { quantity: 15 },
    { scrapQuantity: 1 },
    { dueDate: "2026-11-21" },
    { releaseDate: "2026-11-14" },
    { lowLevelCode: 1 },
    { supplierId: "sup-1" },
    { quantityTrace: { ...TRACE, policyName: "Lot-for-Lot" } }
  ])("updates a matched row in place when it changed to %o", (change) => {
    const order = generated(change);
    expect(diff([stored("plo-1")], [order])).toEqual({
      inserts: [],
      updates: [{ id: "plo-1", order }],
      deleteIds: [],
      matchedIds: new Map([[order.naturalKey, "plo-1"]])
    });
  });

  it("deletes a row no generated order matches, but keeps a held one", () => {
    const rows = [stored("plo-gone"), stored("plo-held", { periodId: "p3" })];
    expect(diff(rows, [], ["plo-held"]).deleteIds).toEqual(["plo-gone"]);
  });

  // jsonb drops a key whose value is undefined; read back, the trace must
  // still equal the generated one, or every run rewrites every row.
});

describe("plannedOrderChanges", () => {
  // The drawer tells a scrap change from an update that changed nothing it
  // shows: both are one Updated change, the second with equal values.
  it("an update keeps the scrap it replaced, and one that changed only the level keeps equal values", () => {
    const scrap = generated({ scrapQuantity: 2 });
    const level = generated({ splitIndex: 1, lowLevelCode: 3 });
    const rows = [stored("plo-scrap"), stored("plo-level", { splitIndex: 1 })];
    const changes = plannedOrderChanges({
      diff: diff(rows, [scrap, level]),
      existing: rows,
      idByKey: new Map()
    });
    expect(changes).toMatchObject([
      {
        change: "Updated",
        plannedOrderId: "plo-scrap",
        scrapQuantity: 2,
        previousScrapQuantity: 0,
        quantity: 10,
        previousQuantity: 10
      },
      {
        change: "Updated",
        plannedOrderId: "plo-level",
        scrapQuantity: 0,
        previousScrapQuantity: 0,
        quantity: 10,
        previousQuantity: 10,
        dueDate: "2026-11-20",
        previousDueDate: "2026-11-20"
      }
    ]);
  });
});

describe("plannedOrdersChangedSince", () => {
  const loaded = [
    { id: "plo-1", status: "Planned", updatedAt: null },
    { id: "plo-2", status: "Firm", updatedAt: "2026-11-13 09:00:00" }
  ];
  const current = (
    overrides: Partial<
      Record<string, Partial<CurrentPlannedOrder> | null>
    > = {},
    extra: CurrentPlannedOrder[] = []
  ): CurrentPlannedOrder[] => [
    ...loaded.flatMap((row) => {
      const override = overrides[row.id];
      if (override === null) return [];
      return [{ ...row, createdSinceRead: false, ...override }];
    }),
    ...extra
  ];

  it("sees no change when every row is as read", () => {
    expect(plannedOrdersChangedSince(loaded, current())).toBe(false);
  });

  it.each([
    [
      "a firm",
      { "plo-1": { status: "Firm", updatedAt: "2026-11-14 10:00:05" } }
    ],
    ["an edit", { "plo-2": { updatedAt: "2026-11-14 10:00:05" } }],
    [
      "a conversion",
      { "plo-1": { status: "Converted", updatedAt: "2026-11-14 10:00:05" } }
    ],
    ["a cancel (the row is deleted)", { "plo-2": null }]
  ] as const)("sees %s", (_name, overrides) => {
    expect(plannedOrdersChangedSince(loaded, current(overrides))).toBe(true);
  });

  it("sees a planned order another run inserted", () => {
    expect(
      plannedOrdersChangedSince(
        loaded,
        current({}, [
          {
            id: "plo-3",
            status: "Planned",
            updatedAt: null,
            createdSinceRead: false
          }
        ])
      )
    ).toBe(true);
  });

  it("sees any row created after the read began", () => {
    expect(
      plannedOrdersChangedSince(
        loaded,
        current({}, [
          {
            id: "plo-4",
            status: "Converted",
            updatedAt: null,
            createdSinceRead: true
          }
        ])
      )
    ).toBe(true);
  });
});

describe("retryOnPlannedOrderChange", () => {
  // The random pause between attempts, counted instead of waited for.
  const pauses = () => {
    const counter = { count: 0, pause: async () => void counter.count++ };
    return counter;
  };

  it("gives up after five changed attempts", async () => {
    const attempts: number[] = [];
    const counter = pauses();
    await expect(
      retryOnPlannedOrderChange(
        async (attempt) => {
          attempts.push(attempt);
          throw new PlannedOrdersChangedError();
        },
        { pause: counter.pause }
      )
    ).rejects.toMatchObject({ cause: expect.any(PlannedOrdersChangedError) });
    expect([attempts, counter.count]).toEqual([[1, 2, 3, 4, 5], 4]);
  });

  it("does not retry any other failure", async () => {
    const attempts: number[] = [];
    const counter = pauses();
    await expect(
      retryOnPlannedOrderChange(
        async (attempt) => {
          attempts.push(attempt);
          throw new Error("connection lost");
        },
        { pause: counter.pause }
      )
    ).rejects.toThrow("connection lost");
    expect([attempts, counter.count]).toEqual([[1], 0]);
  });
});

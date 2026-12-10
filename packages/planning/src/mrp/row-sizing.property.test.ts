// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Laws of the planning suggestions that hold for any item. The seed is fixed,
// so a run repeats; raise RUNS to search further.

import { round } from "@carbon/database/precision";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import type { ChangeCandidate, OpenSupplyOrder } from "./planning-action-types";
import {
  addDays,
  type PlanningPolicyRow,
  sizeRowSupply,
  supplyTarget,
  weekIndexInHorizon
} from "./row-sizing";

const RUNS = 500;

// Each property runs hundreds of cases. A CI runner busy with every package's
// tests runs them about 30 times slower than a laptop, past the 5s default.
vi.setConfig({ testTimeout: 30_000 });
const TODAY = "2026-10-07";
const WEEKS = 8;
const PERIODS = Array.from({ length: WEEKS }, (_, week) => ({
  id: `week${week}`,
  startDate: addDays("2026-10-04", week * 7)
}));

const policy: fc.Arbitrary<PlanningPolicyRow> = fc
  .record({
    reorderingPolicy: fc.constantFrom(
      "Demand-Based Reorder",
      "Fixed Reorder Quantity",
      "Maximum Quantity"
    ),
    reorderPoint: fc.integer({ min: 1, max: 30 }),
    reorderQuantity: fc.constantFrom(10, 25),
    minimumOrderQuantity: fc.constantFrom(0, 8),
    maximumOrderQuantity: fc.constantFrom(0, 40),
    orderMultiple: fc.constantFrom(0, 5),
    lotSize: fc.constantFrom(0, 20),
    demandAccumulationPeriod: fc.constantFrom(1, 2, 4),
    demandAccumulationSafetyStock: fc.constantFrom(0, 10),
    leadTime: fc.constantFrom(0, 3, 7, 14)
  })
  // the item form refuses a maximum at or under the reorder point
  .map((row) => ({ ...row, maximumInventoryQuantity: row.reorderPoint + 20 }));

/**
 * What one order may hold under each policy, from the policy's own rule. The
 * generated order multiple (5) divides every generated limit, so no limit is
 * rounded down to a multiple. 0 is no limit.
 */
function mostOneOrderHolds(policy: PlanningPolicyRow): number {
  switch (policy.reorderingPolicy) {
    case "Demand-Based Reorder": {
      // a batch, and the maximum order quantity, each cap one order
      const limits = [policy.lotSize, policy.maximumOrderQuantity].filter(
        (limit) => limit > 0
      );
      return limits.length > 0 ? Math.min(...limits) : 0;
    }
    case "Fixed Reorder Quantity":
      return policy.reorderQuantity;
    case "Maximum Quantity":
      return policy.maximumOrderQuantity;
    default:
      return 0;
  }
}

const item = fc.record({
  kind: fc.constantFrom("Order" as const, "Make" as const),
  policy,
  onHand: fc.nat(60),
  demand: fc.array(fc.constantFrom(0, 0, 5, 12, 30), {
    minLength: WEEKS,
    maxLength: WEEKS
  }),
  toleranceDays: fc.constantFrom(0, 3, 7),
  orders: fc.array(
    fc.record({
      quantity: fc.integer({ min: 1, max: 40 }),
      day: fc.integer({ min: -10, max: WEEKS * 7 - 5 }),
      conversionFactor: fc.constantFrom(1, 4)
    }),
    { maxLength: 4 }
  )
});
type Item = typeof item extends fc.Arbitrary<infer T> ? T : never;

const openOrder = (
  kind: Item["kind"],
  id: string,
  order: { quantity: number; dueDate: string; conversionFactor?: number }
): OpenSupplyOrder => ({
  ...(kind === "Order" ? { purchaseOrderLineId: id } : { jobId: id }),
  requiresManualAction: false,
  ...order
});

const openOrdersOf = (row: Item) =>
  row.orders.map(({ day, quantity, conversionFactor }, index) =>
    openOrder(row.kind, `open${index}`, {
      dueDate: addDays(TODAY, day),
      ...(row.kind === "Order"
        ? { conversionFactor, quantity: quantity * conversionFactor }
        : { quantity })
    })
  );

function suggestionsFor(row: Item, openOrders: OpenSupplyOrder[]) {
  let stock = row.onHand;
  const projections = PERIODS.map((_, week) => {
    for (const order of openOrders) {
      if (weekIndexInHorizon(PERIODS, order.dueDate) === week) {
        stock += order.quantity;
      }
    }
    stock -= row.demand[week]!;
    return stock;
  });
  const { changeActions, newSupply } = sizeRowSupply({
    kind: row.kind,
    isProjectSegment: false,
    supersessionMode: null,
    quantityToOrder: 0,
    minimumReserveQuantity: 0,
    quantityOnHand: row.onHand,
    onHand: row.onHand,
    draws: [],
    periods: PERIODS,
    projections,
    demandByPeriod: new Map(
      PERIODS.map((period, week) => [period.id, row.demand[week]!])
    ),
    openOrders,
    policy: row.policy,
    preferredSupplierId: null,
    toleranceDays: row.toleranceDays,
    todayDate: TODAY
  });
  return [...changeActions, ...newSupply];
}

/** A purchase order line is written in whole purchase units. */
const asWritten = (order: OpenSupplyOrder, quantity: number) => {
  const unit = order.purchaseOrderLineId ? (order.conversionFactor ?? 1) : 1;
  return order.purchaseOrderLineId
    ? Math.ceil(round(quantity / unit)) * unit
    : quantity;
};

/** The open orders once a planner applies every suggestion. */
function applyAll(
  row: Item,
  openOrders: OpenSupplyOrder[],
  suggestions: ChangeCandidate[],
  idPrefix: string
): OpenSupplyOrder[] {
  const actionOn = new Map(
    suggestions.map((action) => [supplyTarget(action), action])
  );
  const kept = openOrders.flatMap((order) => {
    const action = actionOn.get(supplyTarget(order));
    if (!action) return [order];
    switch (action.type) {
      case "Cancel":
        return [];
      case "Expedite":
      case "Defer":
        return [{ ...order, dueDate: action.suggestedDate }];
      default:
        return [
          { ...order, quantity: asWritten(order, action.suggestedQuantity) }
        ];
    }
  });
  const placed = suggestions
    .filter((action) => supplyTarget(action) === null)
    .map((action, index) => {
      const order = openOrder(row.kind, `${idPrefix}${index}`, {
        quantity: 0,
        dueDate: action.suggestedDate
      });
      return {
        ...order,
        quantity: asWritten(order, action.suggestedQuantity)
      };
    });
  return [...kept, ...placed];
}

const holds = (law: (row: Item, openOrders: OpenSupplyOrder[]) => void) =>
  fc.assert(
    fc.property(item, (row) => {
      law(row, openOrdersOf(row));
    }),
    { seed: 1, numRuns: RUNS }
  );

describe("for any item, the planning suggestions", () => {
  // An Overdue is chased on its order, never applied from planning, so it
  // stays until the order arrives.
  it("run out once a planner applies them, but for overdue orders to chase", () => {
    const toApply = (row: Item, orders: OpenSupplyOrder[]) =>
      suggestionsFor(row, orders).filter((action) => action.type !== "Overdue");
    holds((row, openOrders) => {
      let orders = openOrders;
      for (let run = 0; run < 12; run++) {
        const suggestions = toApply(row, orders);
        if (suggestions.length === 0) return;
        orders = applyAll(row, orders, suggestions, `run${run}-`);
      }
      expect(toApply(row, orders)).toEqual([]);
    });
  });

  it("make at most one change to each open order", () => {
    holds((row, openOrders) => {
      const targets = suggestionsFor(row, openOrders).flatMap(
        (action) => supplyTarget(action) ?? []
      );
      expect(new Set(targets).size).toBe(targets.length);
    });
  });

  it("never pull in or resize an order it is too late to change", () => {
    holds((row, openOrders) => {
      const frozen = new Set(
        openOrders
          .filter(
            (order) => order.dueDate < addDays(TODAY, row.policy.leadTime)
          )
          .map(supplyTarget)
      );
      const types = suggestionsFor(row, openOrders)
        .filter((action) => frozen.has(supplyTarget(action) ?? ""))
        .map((action) => action.type);
      expect(["Cancel", "Defer", "Overdue"]).toEqual(
        expect.arrayContaining(types)
      );
    });
  });

  it("flag only an order past its due date as overdue, for a person to chase", () => {
    holds((row, openOrders) => {
      const dueDateOf = new Map(
        openOrders.map((order) => [supplyTarget(order), order.dueDate])
      );
      for (const action of suggestionsFor(row, openOrders)) {
        if (action.type !== "Overdue") continue;
        expect(dueDateOf.get(supplyTarget(action))! < TODAY).toBe(true);
        expect(action).toMatchObject({
          isASAP: true,
          requiresManualAction: true
        });
      }
    });
  });

  it("never move an order to a date that has passed", () => {
    holds((row, openOrders) => {
      for (const action of suggestionsFor(row, openOrders)) {
        if (action.type !== "Expedite" && action.type !== "Defer") continue;
        expect(action.suggestedDate >= TODAY).toBe(true);
      }
    });
  });

  it("order a real quantity, never more than one order may hold", () => {
    holds((row, openOrders) => {
      const maximum = mostOneOrderHolds(row.policy);
      for (const action of suggestionsFor(row, openOrders)) {
        if (!["Order", "Make", "Increase"].includes(action.type)) continue;
        expect(action.suggestedQuantity).toBeGreaterThan(0);
        if (maximum > 0) {
          expect(round(action.suggestedQuantity)).toBeLessThanOrEqual(maximum);
        }
      }
    });
  });
});

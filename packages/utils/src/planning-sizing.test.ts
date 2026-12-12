// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { parseDate } from "@internationalized/date";
import { describe, expect, it } from "vitest";
import type { PlanningSizingParams } from "./planning-sizing";
import {
  computePlanningOrders,
  orderSizingRules,
  planDemandForecast,
  reducedOrderQuantity,
  splitIntoOrders
} from "./planning-sizing";

const params = (
  overrides: Partial<PlanningSizingParams> = {}
): PlanningSizingParams => ({
  reorderPoint: 0,
  reorderQuantity: 0,
  minimumOrderQuantity: 0,
  maximumOrderQuantity: 0,
  orderMultiple: 0,
  lotSize: 0,
  maximumInventoryQuantity: 0,
  demandAccumulationPeriod: 1,
  demandAccumulationSafetyStock: 0,
  leadTime: 7,
  ...overrides
});

const weeklyPeriods = (startDates: string[]) =>
  startDates.map((startDate, i) => ({ id: `p${i + 1}`, startDate }));

const TODAY = "2026-09-11";

describe("computePlanningOrders", () => {
  it("Manual Reorder returns no orders", () => {
    expect(
      computePlanningOrders({
        reorderingPolicy: "Manual Reorder",
        periods: weeklyPeriods(["2026-10-05"]),
        projections: [-50],
        todayDate: TODAY,
        params: params({ reorderPoint: 10 })
      })
    ).toEqual([]);
  });

  it("unknown policy returns no orders", () => {
    expect(
      computePlanningOrders({
        reorderingPolicy: "Bogus",
        periods: weeklyPeriods(["2026-10-05"]),
        projections: [-50],
        todayDate: TODAY,
        params: params()
      })
    ).toEqual([]);
  });

  describe("Demand-Based Reorder", () => {
    it("sizes to end-of-window shortfall and dates at the first dip", () => {
      const orders = computePlanningOrders({
        reorderingPolicy: "Demand-Based Reorder",
        periods: weeklyPeriods([
          "2026-10-05",
          "2026-10-12",
          "2026-10-19",
          "2026-10-26"
        ]),
        projections: [8, 5, 12, 3],
        todayDate: TODAY,
        params: params({
          demandAccumulationPeriod: 2,
          demandAccumulationSafetyStock: 10
        })
      });

      // Window 1 (p1-p2): dip at p1 (8 < 10), end-of-window 5 → order 5 at p1.
      // Window 2 (p3-p4): +5 already ordered → 17, 8; dip at p4, end 8 → order 2.
      expect(orders).toHaveLength(2);
      expect(orders[0]).toMatchObject({
        periodId: "p1",
        dueDate: "2026-10-05",
        startDate: "2026-09-28",
        quantity: 5,
        isASAP: false,
        policyName: "Demand-Based Reorder"
      });
      expect(orders[0]?.triggerValues).toMatchObject({
        projectedStock: 5,
        safetyStock: 10,
        leadTime: 7
      });
      expect(orders[1]).toMatchObject({
        periodId: "p4",
        dueDate: "2026-10-26",
        quantity: 2
      });
    });

    // The form refuses 0, but an import or API write can store it, and a
    // step of 0 never ended the window loop — the planning page hung.
    it("splits a shortfall past the maximum order quantity into several orders", () => {
      const split = computePlanningOrders({
        reorderingPolicy: "Demand-Based Reorder",
        periods: weeklyPeriods(["2026-10-05"]),
        projections: [0],
        todayDate: TODAY,
        params: params({
          demandAccumulationSafetyStock: 100,
          maximumOrderQuantity: 30
        })
      });
      expect(split.map((o) => o.quantity)).toEqual([30, 30, 30, 10]);
      // the next window sees the whole 100 as ordered
      const covered = computePlanningOrders({
        reorderingPolicy: "Demand-Based Reorder",
        periods: weeklyPeriods(["2026-10-05", "2026-10-12"]),
        projections: [0, 0],
        todayDate: TODAY,
        params: params({
          demandAccumulationSafetyStock: 100,
          maximumOrderQuantity: 30
        })
      });
      expect(covered.map((o) => o.periodId)).toEqual(["p1", "p1", "p1", "p1"]);
    });

    it("applies min OQ and order multiple", () => {
      // Shortfall 7, rounded up to multiple 5 → 10
      const multiple = computePlanningOrders({
        reorderingPolicy: "Demand-Based Reorder",
        periods: weeklyPeriods(["2026-10-05"]),
        projections: [3],
        todayDate: TODAY,
        params: params({
          demandAccumulationSafetyStock: 10,
          orderMultiple: 5
        })
      });
      expect(multiple[0]?.quantity).toBe(10);

      // Shortfall 2, floored to min OQ 6
      const minimum = computePlanningOrders({
        reorderingPolicy: "Demand-Based Reorder",
        periods: weeklyPeriods(["2026-10-05"]),
        projections: [8],
        todayDate: TODAY,
        params: params({
          demandAccumulationSafetyStock: 10,
          minimumOrderQuantity: 6
        })
      });
      expect(minimum[0]?.quantity).toBe(6);
    });

    // The reschedule check dates each order by the first demand it covers.
    // Dated all in the window's first week, the batches for weeks 3 and 4
    // read as early and got a Defer the moment they were raised.
  });

  describe("Fixed Reorder Quantity", () => {
    it("orders reorderQuantity per day until the reorder point is covered", () => {
      const orders = computePlanningOrders({
        reorderingPolicy: "Fixed Reorder Quantity",
        periods: weeklyPeriods(["2026-10-05"]),
        projections: [3],
        todayDate: TODAY,
        params: params({ reorderPoint: 10, reorderQuantity: 4, leadTime: 3 })
      });
      // 3 → +4 (=7) → +4 (=11 ≥ 10) stop
      expect(orders.map((o) => o.quantity)).toEqual([4, 4]);
      expect(orders.map((o) => o.dueDate)).toEqual([
        "2026-10-05",
        "2026-10-06"
      ]);
      expect(orders[0]?.startDate).toBe("2026-10-02");
      expect(orders[0]?.triggerValues).toMatchObject({
        projectedStock: 3,
        reorderPoint: 10,
        reorderQuantity: 4
      });
    });

    it("falls back to reorderPoint as the order quantity when reorderQuantity is 0", () => {
      const orders = computePlanningOrders({
        reorderingPolicy: "Fixed Reorder Quantity",
        periods: weeklyPeriods(["2026-10-05"]),
        projections: [3],
        todayDate: TODAY,
        params: params({ reorderPoint: 10, reorderQuantity: 0 })
      });
      expect(orders.map((o) => o.quantity)).toEqual([10]);
    });

    // One order per working day capped a week at five, so a reorder quantity
    // of 1 never caught up with a reorder point above 5.
    // Both settings at their default 0 on a short item ordered 0, five times
    // per short week, and every one became an "Order 0" planning action.
    it("suggests nothing when both the reorder point and quantity are 0", () => {
      const orders = computePlanningOrders({
        reorderingPolicy: "Fixed Reorder Quantity",
        periods: weeklyPeriods(["2026-10-05", "2026-10-12"]),
        projections: [-20, -20],
        todayDate: TODAY,
        params: params({ reorderPoint: 0, reorderQuantity: 0 })
      });
      expect(orders).toEqual([]);
    });
  });

  describe("Maximum Quantity", () => {
    // The item planning form hides Reorder Quantity for this policy, so it is blank.
    it("raises a fill below the minimum order quantity to the minimum", () => {
      const orders = computePlanningOrders({
        reorderingPolicy: "Maximum Quantity",
        periods: weeklyPeriods(["2026-10-05"]),
        projections: [4],
        todayDate: TODAY,
        params: params({
          reorderPoint: 5,
          maximumInventoryQuantity: 10,
          minimumOrderQuantity: 25
        })
      });
      expect(orders.map((o) => o.quantity)).toEqual([25]);
    });

    it("applies order multiple and max OQ clamps", () => {
      const orders = computePlanningOrders({
        reorderingPolicy: "Maximum Quantity",
        periods: weeklyPeriods(["2026-10-05"]),
        projections: [2],
        todayDate: TODAY,
        params: params({
          reorderPoint: 5,
          maximumInventoryQuantity: 20,
          orderMultiple: 5
        })
      });
      // required 18 → multiple 5 → 20
      expect(orders.map((o) => o.quantity)).toEqual([20]);
    });

    // One job per serialized unit (maximum order quantity 1): the week was
    // capped at five orders and stopped at the reorder point, so a buffer of
    // 10 / 15 never filled.
    it("fills to the maximum, not the reorder point, when each order is capped", () => {
      const orders = computePlanningOrders({
        reorderingPolicy: "Maximum Quantity",
        periods: weeklyPeriods(["2026-10-05"]),
        projections: [2],
        todayDate: TODAY,
        params: params({
          reorderPoint: 5,
          maximumInventoryQuantity: 20,
          maximumOrderQuantity: 4
        })
      });
      // 2 + 4 + 4 + 4 + 4 + 2 = 20
      expect(orders.map((o) => o.quantity)).toEqual([4, 4, 4, 4, 2]);
    });

    // A maximum set below the reorder point must not leave the item short:
    // the reorder point is the floor it fills to.
  });

  describe("isASAP", () => {
    it("is true only when the start date is strictly before today", () => {
      const base = {
        reorderingPolicy: "Fixed Reorder Quantity",
        periods: weeklyPeriods(["2026-09-15"]),
        projections: [0],
        params: params({ reorderPoint: 1, reorderQuantity: 5, leadTime: 4 })
      };
      // startDate = 2026-09-11
      const onToday = computePlanningOrders({
        ...base,
        todayDate: "2026-09-11"
      });
      expect(onToday[0]?.isASAP).toBe(false);

      const afterToday = computePlanningOrders({
        ...base,
        todayDate: "2026-09-12"
      });
      expect(afterToday[0]?.isASAP).toBe(true);
    });
  });
});

describe("orderSizingRules", () => {
  const item = {
    reorderPoint: 0,
    reorderQuantity: 0,
    minimumOrderQuantity: 0,
    maximumOrderQuantity: 0,
    orderMultiple: 0,
    lotSize: 0
  };

  it("Demand-Based Reorder: one order per batch, never past batch or max", () => {
    expect(
      orderSizingRules("Demand-Based Reorder", {
        ...item,
        lotSize: 50,
        maximumOrderQuantity: 40,
        minimumOrderQuantity: 5,
        orderMultiple: 10
      })
    ).toEqual({
      perOrder: 40,
      daily: false,
      maximum: 40,
      minimum: 5,
      multiples: [10]
    });
    // a batch alone sizes the order
    expect(
      orderSizingRules("Demand-Based Reorder", { ...item, lotSize: 50 })
    ).toMatchObject({ perOrder: 50, maximum: 50 });
    // a maximum off the multiple is floored to it; under the multiple, the
    // multiple is the cap
    expect(
      orderSizingRules("Demand-Based Reorder", {
        ...item,
        maximumOrderQuantity: 25,
        orderMultiple: 10
      })
    ).toMatchObject({ perOrder: 20, maximum: 20 });
    expect(
      orderSizingRules("Demand-Based Reorder", {
        ...item,
        maximumOrderQuantity: 8,
        orderMultiple: 10
      })
    ).toMatchObject({ perOrder: 10, maximum: 10 });
  });

  it("Fixed Reorder Quantity: every order is the fixed quantity", () => {
    expect(
      orderSizingRules("Fixed Reorder Quantity", {
        ...item,
        reorderQuantity: 100
      })
    ).toMatchObject({
      perOrder: 100,
      daily: true,
      maximum: 100,
      multiples: [100]
    });
    // no reorder quantity orders the reorder point
    expect(
      orderSizingRules("Fixed Reorder Quantity", { ...item, reorderPoint: 30 })
    ).toMatchObject({ perOrder: 30, maximum: 30 });
  });

  it("Maximum Quantity: orders up to the maximum, on lot multiples", () => {
    expect(
      orderSizingRules("Maximum Quantity", {
        ...item,
        maximumOrderQuantity: 200,
        lotSize: 50,
        orderMultiple: 1
      })
    ).toEqual({
      perOrder: 200,
      daily: true,
      maximum: 200,
      minimum: 0,
      multiples: [0, 50]
    });
  });

  it("Stock Only and Manual Reorder size by no rule", () => {
    for (const policy of ["Stock Only", "Manual Reorder", null]) {
      expect(
        orderSizingRules(policy, { ...item, lotSize: 50, orderMultiple: 10 })
      ).toEqual({
        perOrder: 0,
        daily: false,
        maximum: 0,
        minimum: 0,
        multiples: []
      });
    }
  });
});

describe("splitIntoOrders", () => {
  // The split must give back exactly the orders computePlanningOrders sized
  // for the week, or summing them into one action loses them.
  // A one-unit buffer refills in more orders than a week has working days:
  // the split of the week's sum must give back every order on its own day.
  it.each([
    ["Fixed Reorder Quantity", { reorderPoint: 10, reorderQuantity: 1 }, 10],
    [
      "Maximum Quantity",
      {
        reorderPoint: 10,
        maximumInventoryQuantity: 15,
        maximumOrderQuantity: 1
      },
      15
    ]
  ] as const)(
    "round-trips a week of more than five one-unit %s orders, due dates included",
    (policy, overrides, count) => {
      const orders = computePlanningOrders({
        reorderingPolicy: policy,
        periods: weeklyPeriods(["2026-10-05"]),
        projections: [0],
        todayDate: TODAY,
        params: params(overrides)
      });
      expect(orders).toHaveLength(count);
      const total = orders.reduce((sum, o) => sum + o.quantity, 0);
      expect(
        splitIntoOrders(total, orderSizingRules(policy, params(overrides))).map(
          (o) => ({
            quantity: o.quantity,
            dueDate: parseDate("2026-10-05")
              .add({ days: o.dayOffset })
              .toString()
          })
        )
      ).toEqual(
        orders.map((o) => ({ quantity: o.quantity, dueDate: o.dueDate }))
      );
    }
  );

  // Demand-Based Reorder batches land in the week each is needed, and MRP
  // sums each week into one action: every week's split must give back that
  // week's batches, due dates included.
  it("round-trips Demand-Based Reorder batches spread over several weeks", () => {
    const overrides = { demandAccumulationPeriod: 4, lotSize: 25 };
    const orders = computePlanningOrders({
      reorderingPolicy: "Demand-Based Reorder",
      periods: weeklyPeriods([
        "2026-10-05",
        "2026-10-12",
        "2026-10-19",
        "2026-10-26"
      ]),
      projections: [-50, -60, -75, -95],
      todayDate: TODAY,
      params: params(overrides)
    });
    const rules = orderSizingRules("Demand-Based Reorder", params(overrides));
    const weeks = [...new Set(orders.map((o) => o.periodId))];
    // 95 short: two batches for p1, one for p2, the remainder for p4 (p3 is
    // exactly covered)
    expect(weeks).toEqual(["p1", "p2", "p4"]);
    for (const week of weeks) {
      const inWeek = orders.filter((o) => o.periodId === week);
      const total = inWeek.reduce((sum, o) => sum + o.quantity, 0);
      const weekStart = inWeek[0]!.dueDate;
      expect(
        splitIntoOrders(total, rules).map((o) => ({
          quantity: o.quantity,
          dueDate: parseDate(weekStart).add({ days: o.dayOffset }).toString()
        }))
      ).toEqual(
        inWeek.map((o) => ({ quantity: o.quantity, dueDate: o.dueDate }))
      );
    }
  });
});

describe("reducedOrderQuantity", () => {
  const rules = { minimum: 0, multiples: [] as number[] };

  it("never exceeds the order as it stands", () => {
    expect(reducedOrderQuantity(42, 45, { ...rules, multiples: [10] })).toBe(
      45
    );
  });
});

describe("planDemandForecast", () => {
  it.each([
    ["Fixed Reorder Quantity", false],
    ["Maximum Quantity", false],
    ["Demand-Based Reorder", true],
    ["Manual Reorder", true],
    [null, true]
  ])("%s plans its forecast: %s", (policy, plans) => {
    expect(planDemandForecast(policy)).toBe(plans);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { computePlanningOrders } from "@carbon/utils/planning-sizing";
import { describe, expect, it } from "vitest";
import {
  convertOrdersToIncreases,
  deriveChangeActions,
  firstNeedPeriodByOrder,
  type PlanningPolicyRow,
  projectionsWithExpedites,
  type RowSizingInput,
  sizeRowSupply
} from "./row-sizing";

const PERIODS = [
  { id: "p1", startDate: "2026-10-05" },
  { id: "p2", startDate: "2026-10-12" },
  { id: "p3", startDate: "2026-10-19" },
  { id: "p4", startDate: "2026-10-26" },
  { id: "p5", startDate: "2026-11-02" }
];

function base(
  overrides: Omit<Partial<RowSizingInput>, "policy"> & {
    policy?: Partial<PlanningPolicyRow>;
  } = {}
): RowSizingInput {
  const { policy, ...rest } = overrides;
  return {
    kind: "Order",
    isProjectSegment: false,
    supersessionMode: null,
    quantityToOrder: 0,
    minimumReserveQuantity: 0,
    quantityOnHand: 0,
    onHand: 0,
    draws: [],
    periods: PERIODS,
    projections: [0, 0, 0, 0, 0],
    demandByPeriod: new Map(),
    openOrders: [],
    preferredSupplierId: "sup-1",
    toleranceDays: 7,
    todayDate: "2026-09-11",
    ...rest,
    policy: {
      reorderingPolicy: "Demand-Based Reorder",
      reorderPoint: 0,
      reorderQuantity: 0,
      minimumOrderQuantity: 0,
      maximumOrderQuantity: 0,
      orderMultiple: 0,
      lotSize: 0,
      maximumInventoryQuantity: 0,
      demandAccumulationPeriod: 1,
      demandAccumulationSafetyStock: 0,
      leadTime: 0,
      ...policy
    }
  };
}

const poLine = (
  purchaseOrderLineId: string,
  quantity: number,
  dueDate: string
) => ({ purchaseOrderLineId, quantity, dueDate, requiresManualAction: false });

const openJob = (jobId: string, quantity: number, dueDate: string) => ({
  jobId,
  quantity,
  dueDate,
  requiresManualAction: false
});

const NO_TARGET = {
  latestOrderDate: null,
  isASAP: false,
  purchaseOrderLineId: null,
  jobId: null,
  plannedOrderId: null,
  requiresManualAction: false,
  supplierId: null,
  policyName: null,
  reason: null,
  triggerValues: null
};

/** An action with no target, date to order by or reason. */
const change = <const T extends object>(overrides: T) =>
  ({ ...NO_TARGET, ...overrides }) as Omit<typeof NO_TARGET, keyof T> & T;

const newOrder = {
  type: "Order",
  purchaseOrderLineId: null,
  jobId: null,
  plannedOrderId: null,
  requiresManualAction: false,
  supplierId: "sup-1",
  isASAP: false,
  reason: null
} as const;

describe("sizeRowSupply", () => {
  // On-hand 5, need 60 in week 2, reorder point 10, reorder quantity 50.
  // Week 1 ends at 5 (< 10): order 50. Week 2 ends at -55 + 50 = -5 (< 10):
  // order 50 more. Week 3 on ends at 45.
  it("orders whole reorder quantities each week the projection falls below the reorder point", () => {
    const result = sizeRowSupply(
      base({
        onHand: 5,
        demandByPeriod: new Map([["p2", 60]]),
        projections: [5, -55, -55, -55, -55],
        policy: {
          reorderingPolicy: "Fixed Reorder Quantity",
          reorderPoint: 10,
          reorderQuantity: 50,
          leadTime: 3
        }
      })
    );
    expect(result).toEqual({
      changeActions: [],
      newSupply: [
        {
          ...newOrder,
          periodId: "p1",
          suggestedQuantity: 50,
          suggestedDate: "2026-10-05",
          horizonDate: "2026-10-05",
          latestOrderDate: "2026-10-02",
          policyName: "Fixed Reorder Quantity",
          triggerValues: {
            projectedStock: 5,
            reorderPoint: 10,
            reorderQuantity: 50,
            leadTime: 3
          }
        },
        {
          ...newOrder,
          periodId: "p2",
          suggestedQuantity: 50,
          suggestedDate: "2026-10-12",
          horizonDate: "2026-10-12",
          latestOrderDate: "2026-10-09",
          policyName: "Fixed Reorder Quantity",
          triggerValues: {
            projectedStock: -5,
            reorderPoint: 10,
            reorderQuantity: 50,
            leadTime: 3
          }
        }
      ]
    });
  });

  // 25 a week for 4 weeks, one 4-week window, batch size 25: the window is
  // short by 100, made as 4 batches of 25, each due the week it is needed.
  // Reorder point 10, maximum 15, one unit per job: the run before raised 15
  // jobs of 1 to fill to the maximum. Each is still wanted, so the next run
  // must not offer to Cancel the five above the reorder point.
  it("keeps every order a Maximum Quantity item holds up to its maximum", () => {
    const days = [
      "2026-10-05",
      "2026-10-06",
      "2026-10-07",
      "2026-10-08",
      "2026-10-09"
    ];
    const result = sizeRowSupply(
      base({
        kind: "Make",
        projections: [15, 15, 15, 15, 15],
        openOrders: Array.from({ length: 15 }, (_, i) =>
          openJob(`job-${i + 1}`, 1, days[i % 5] ?? "2026-10-05")
        ),
        policy: {
          reorderingPolicy: "Maximum Quantity",
          reorderPoint: 10,
          maximumInventoryQuantity: 15,
          maximumOrderQuantity: 1
        }
      })
    );
    expect(result).toEqual({ changeActions: [], newSupply: [] });
  });

  // Need 15 in week 2, an open PO of 10 lands that week: short by 5. The PO
  // is on time and fully needed, so it gets no change action, and the new
  // order of 5 folds into it as one Increase to 15.
  it("folds the shortfall into a same-week open PO as one Increase", () => {
    const result = sizeRowSupply(
      base({
        demandByPeriod: new Map([["p2", 15]]),
        projections: [0, -5, -5, -5, -5],
        openOrders: [poLine("pol-1", 10, "2026-10-12")]
      })
    );
    expect(result).toEqual({
      changeActions: [],
      newSupply: [
        {
          ...newOrder,
          type: "Increase",
          periodId: "p2",
          suggestedQuantity: 15,
          suggestedDate: "2026-10-12",
          horizonDate: "2026-10-12",
          latestOrderDate: "2026-10-12",
          purchaseOrderLineId: "pol-1",
          supplierId: null,
          policyName: "Demand-Based Reorder",
          reason: "Increase from 10 to cover a shortfall of 5",
          triggerValues: {
            projectedStock: -5,
            safetyStock: 0,
            lotSize: 0,
            leadTime: 0
          }
        }
      ]
    });
  });
});

const TODAY = "2026-09-11";
const TOLERANCE = 7;

/** The coverage walk's fixed inputs: the weeks, no floor, a 7-day tolerance. */
const coverage = {
  periods: PERIODS,
  policyFloor: 0,
  toleranceDays: TOLERANCE,
  todayDate: TODAY
};

describe("deriveChangeActions", () => {
  it("gives no verdict on an order due after the last planning week", () => {
    // PERIODS ends with the week of 2026-11-02. Demand beyond it is not
    // loaded, so an order out there is not "unneeded" — it is unjudged.
    const actions = deriveChangeActions({
      ...coverage,
      onHand: 0,
      demandPeriods: [],
      openOrders: [
        // first day past the horizon
        poLine("pol-far", 25, "2026-11-09")
      ]
    });
    expect(actions).toEqual([]);
  });

  // The floor used to take what the demand walk left, undated: an order
  // holding safety stock was dated by a later demand and offered a Defer, and
  // applying it put stock under the floor until that date.
  it("carries requiresManualAction from the committed target", () => {
    const actions = deriveChangeActions({
      ...coverage,
      onHand: 100,
      demandPeriods: [],
      openOrders: [
        {
          purchaseOrderLineId: "pol-sent",
          quantity: 10,
          dueDate: "2026-10-12",
          requiresManualAction: true
        }
      ]
    });
    expect(actions[0]).toMatchObject({
      type: "Cancel",
      requiresManualAction: true
    });
  });

  // An overdue order arrives today at the earliest. Measured from its old due
  // date it read as early and was offered a Defer to a date already past. It
  // is frozen, so no Expedite can pull it in: the planner chases it instead.
  it("raises Overdue for an overdue order that is needed now", () => {
    const actions = deriveChangeActions({
      ...coverage,
      todayDate: "2026-10-07",
      onHand: 0,
      demandPeriods: [
        { periodId: "p1", startDate: "2026-10-05", quantity: 10 }
      ],
      openOrders: [
        // two weeks late
        poLine("pol-1", 10, "2026-09-23")
      ]
    });
    expect(actions).toEqual([
      {
        type: "Overdue",
        periodId: "p1",
        purchaseOrderLineId: "pol-1",
        jobId: null,
        plannedOrderId: null,
        suggestedQuantity: 10,
        suggestedDate: "2026-09-23",
        horizonDate: "2026-09-23",
        latestOrderDate: null,
        isASAP: true,
        requiresManualAction: true,
        supplierId: null,
        policyName: null,
        triggerValues: null,
        reason: "Overdue and still required"
      }
    ]);
  });

  // The order is partly surplus, but a frozen order cannot be cut back
  // either: Overdue is its one action.
  // Frozen by its lead time but not yet overdue: no Expedite can pull it in
  // and it is not late, so it gets nothing, and the need it misses becomes
  // new supply (`firstNeedPeriodByOrder`).
  // An unreleased document is not being made or shipped: its ASAP Release
  // is the action, and an Overdue beside it would hide it in the drawer.
  // MRP owns a planned order's date, and a planned order is never frozen.
  // Apply moves a PO line's required date; a supplier's promised date
  // outranks it, so applying a date change there moved nothing and the same
  // action came back every run.
  it("sends a date change on a promised line to the PO for review", () => {
    const promised = (dueDate: string, needStart: string, periodId: string) =>
      deriveChangeActions({
        ...coverage,
        onHand: 0,
        demandPeriods: [{ periodId, startDate: needStart, quantity: 10 }],
        openOrders: [
          {
            purchaseOrderLineId: "pol-1",
            quantity: 10,
            dueDate,
            requiresManualAction: false,
            dateIsPromised: true
          }
        ]
      });

    expect(promised("2026-10-26", "2026-10-05", "p1")[0]).toMatchObject({
      type: "Expedite",
      requiresManualAction: true
    });
    expect(promised("2026-10-05", "2026-10-26", "p4")[0]).toMatchObject({
      type: "Defer",
      requiresManualAction: true
    });
  });

  it("still lets a promised line's quantity be changed", () => {
    const actions = deriveChangeActions({
      ...coverage,
      onHand: 100,
      demandPeriods: [
        { periodId: "p1", startDate: "2026-10-05", quantity: 10 }
      ],
      openOrders: [
        {
          purchaseOrderLineId: "pol-1",
          quantity: 10,
          dueDate: "2026-10-05",
          requiresManualAction: false,
          dateIsPromised: true
        }
      ]
    });
    expect(actions[0]).toMatchObject({
      type: "Cancel",
      requiresManualAction: false
    });
  });

  // Apply changes a PO line in whole PURCHASE units (it writes
  // round(suggested / conversionFactor, Up)). A Decrease to 55 on a line
  // bought in tens became 60, and the next run offered "Decrease to 55" again.
  describe("on a purchase order line, quantities are whole purchase units", () => {
    it("leaves a job's quantity unrounded", () => {
      const actions = deriveChangeActions({
        ...coverage,
        onHand: 0,
        demandPeriods: [
          { periodId: "p2", startDate: "2026-10-12", quantity: 12.5 }
        ],
        openOrders: [openJob("job-1", 13, "2026-10-12")]
      });
      expect(actions[0]).toMatchObject({
        type: "Decrease",
        suggestedQuantity: 12.5
      });
    });
  });

  // MRP's weeks start on Sunday; most days, that is before today. Apply
  // writes an Expedite's date onto the order, so an Expedite to the week
  // start put the order "overdue", it read as arriving today, four days after
  // the week start it was measured against, and the same Expedite came back
  // every run.
  describe("an Expedite never asks for a date before today", () => {
    const weeks = [
      { id: "w1", startDate: "2026-10-04" }, // Sunday
      { id: "w2", startDate: "2026-10-11" },
      { id: "w3", startDate: "2026-10-18" },
      { id: "w4", startDate: "2026-10-25" },
      { id: "w5", startDate: "2026-11-01" }
    ];
    const thursday = "2026-10-08";
    const expedite = (dueDate: string) =>
      deriveChangeActions({
        periods: weeks,
        policyFloor: 0,
        toleranceDays: 2,
        todayDate: thursday,
        onHand: 0,
        demandPeriods: [
          { periodId: "w1", startDate: "2026-10-04", quantity: 10 }
        ],
        openOrders: [
          {
            purchaseOrderLineId: "pol-1",
            quantity: 10,
            dueDate,
            requiresManualAction: false
          }
        ]
      });

    // No Expedite comes back for the moved line; it is 4 days late by now
    // and still needed, which is an Overdue to chase, not a date to move.
    it("expedites a later line to today, not to the week start", () => {
      const actions = expedite("2026-11-01");
      expect(actions).toHaveLength(1);
      expect(actions[0]).toMatchObject({
        type: "Expedite",
        periodId: "w1",
        suggestedDate: thursday,
        horizonDate: thursday,
        isASAP: true,
        reason: "Needed 24 days earlier than its current date"
      });
    });
  });
});

describe("order-quantity rules on change actions", () => {
  const jobDecrease = (
    need: number,
    quantity: number,
    orderRules: { minimum: number; multiples: number[] }
  ) =>
    deriveChangeActions({
      ...coverage,
      onHand: 0,
      demandPeriods: [
        { periodId: "p2", startDate: "2026-10-12", quantity: need }
      ],
      openOrders: [
        {
          jobId: "job-1",
          quantity,
          dueDate: "2026-10-12", // on time → no date action
          requiresManualAction: false
        }
      ],
      orderRules
    });

  it("decreases a job to a whole order multiple, not the bare requirement", () => {
    const actions = jobDecrease(37, 50, { minimum: 0, multiples: [10] });
    expect(actions).toHaveLength(1);
    expect(actions[0]).toMatchObject({
      type: "Decrease",
      suggestedQuantity: 40
    });
  });
});

// An order whose due date less lead time is before today is already being
// made or shipped. HR-TORSO: an overdue job J000438 (111) got "Increase to
// 131" beside a Make for the same week, and the planner read the two as
// ordering twice. Nothing can change such an order in time.
describe("frozen orders (due date less lead time before today)", () => {
  // TODAY is 2026-09-11
  const overdueJob = {
    jobId: "job-1",
    quantity: 111,
    dueDate: "2026-09-04",
    requiresManualAction: true
  };

  it("never increases an overdue order — the shortfall stays a new order", () => {
    const make = change({
      type: "Make" as const,
      periodId: "p1",
      suggestedQuantity: 20,
      suggestedDate: "2026-09-11",
      horizonDate: "2026-09-11",
      latestOrderDate: "2026-09-04",
      isASAP: true,
      policyName: "Demand-Based Reorder"
    });
    const [action] = convertOrdersToIncreases({
      sizingCandidates: [make],
      openOrders: [overdueJob],
      changeActions: [],
      toleranceDays: TOLERANCE,
      todayDate: TODAY,
      leadTimeDays: 7
    });
    expect(action).toMatchObject({ type: "Make", suggestedQuantity: 20 });
  });

  it("never expedites a frozen order, and the projection leaves it where it lands", () => {
    // needed in p1 (Oct 5), lands in p3 (Oct 19); a 60-day lead time means
    // it is already in flight
    const late = poLine("pol-1", 10, "2026-10-19");
    const coverage = {
      onHand: 0,
      demandPeriods: [
        { periodId: "p1", startDate: "2026-10-05", quantity: 10 }
      ],
      openOrders: [late],
      periods: PERIODS,
      policyFloor: 0
    };
    expect(
      deriveChangeActions({
        ...coverage,
        toleranceDays: TOLERANCE,
        todayDate: TODAY,
        leadTimeDays: 60
      })
    ).toEqual([]);
    expect(
      firstNeedPeriodByOrder(coverage, {
        toleranceDays: TOLERANCE,
        todayDate: TODAY,
        leadTimeDays: 60
      }).has("pol-1")
    ).toBe(false);
    // with time to change it, it is expedited as before
    expect(
      deriveChangeActions({
        ...coverage,
        toleranceDays: TOLERANCE,
        todayDate: TODAY,
        leadTimeDays: 7
      })[0]
    ).toMatchObject({ type: "Expedite" });
  });
});

describe("convertOrdersToIncreases", () => {
  const orderCandidate = change({
    type: "Order" as const,
    periodId: "p2",
    suggestedQuantity: 5,
    suggestedDate: "2026-10-12",
    horizonDate: "2026-10-12",
    latestOrderDate: "2026-10-07",
    supplierId: "sup-1",
    policyName: "Demand-Based Reorder"
  });

  it("an Increase keeps the order-by date and takes the earlier fence date", () => {
    const [action] = convertOrdersToIncreases({
      sizingCandidates: [orderCandidate],
      openOrders: [
        // 3 days before the suggestion, inside tolerance
        poLine("pol-1", 10, "2026-10-09")
      ],
      changeActions: [],
      toleranceDays: TOLERANCE,
      todayDate: TODAY
    });
    expect(action).toMatchObject({
      type: "Increase",
      horizonDate: "2026-10-09",
      latestOrderDate: "2026-10-07"
    });
  });

  it("keeps the Order when the open PO already carries a date action (one action per target)", () => {
    const [action] = convertOrdersToIncreases({
      sizingCandidates: [orderCandidate],
      openOrders: [poLine("pol-1", 10, "2026-10-12")],
      changeActions: [
        change({
          type: "Expedite",
          periodId: "p1",
          suggestedQuantity: 10,
          suggestedDate: "2026-10-05",
          horizonDate: "2026-10-05",
          purchaseOrderLineId: "pol-1"
        })
      ],
      toleranceDays: TOLERANCE,
      todayDate: TODAY
    });
    expect(action?.type).toBe("Order");
  });

  it("never grows a job past the batch size — the batch stays a new job", () => {
    const make = {
      ...orderCandidate,
      type: "Make" as const,
      supplierId: null,
      suggestedQuantity: 50
    };
    const [action] = convertOrdersToIncreases({
      sizingCandidates: [make],
      openOrders: [openJob("job-1", 50, "2026-10-12")],
      changeActions: [],
      toleranceDays: TOLERANCE,
      todayDate: TODAY,
      maximumPerOrder: 50
    });
    expect(action).toMatchObject({ type: "Make", suggestedQuantity: 50 });
  });

  it("still folds a suggestion the open order has room for", () => {
    const make = {
      ...orderCandidate,
      type: "Make" as const,
      supplierId: null,
      suggestedQuantity: 20
    };
    const [action] = convertOrdersToIncreases({
      sizingCandidates: [make],
      openOrders: [openJob("job-1", 30, "2026-10-12")],
      changeActions: [],
      toleranceDays: TOLERANCE,
      todayDate: TODAY,
      maximumPerOrder: 50
    });
    expect(action).toMatchObject({
      type: "Increase",
      jobId: "job-1",
      suggestedQuantity: 50
    });
  });

  it("never folds a Make suggestion into a purchase order", () => {
    const [action] = convertOrdersToIncreases({
      sizingCandidates: [{ ...orderCandidate, type: "Make" as const }],
      openOrders: [poLine("pol-1", 10, "2026-10-12")],
      changeActions: [],
      toleranceDays: TOLERANCE,
      todayDate: TODAY
    });
    expect(action?.type).toBe("Make");
  });

  // The Increase is a change to THAT line, on that line's PO; the item's
  // preferred supplier may not be the one it was bought from.
  // This week's suggestion is due on the week's Sunday; an order expedited
  // to today is the same week's supply, whatever the tolerance.
  it("folds this week's suggestion into an order due today", () => {
    const [action] = convertOrdersToIncreases({
      sizingCandidates: [
        {
          ...orderCandidate,
          suggestedDate: "2026-10-04", // Sunday, the week start
          horizonDate: "2026-10-04"
        }
      ],
      openOrders: [
        // today, a Thursday
        poLine("pol-1", 10, "2026-10-08")
      ],
      changeActions: [],
      toleranceDays: 2,
      todayDate: "2026-10-08"
    });
    expect(action).toMatchObject({
      type: "Increase",
      purchaseOrderLineId: "pol-1"
    });
  });
});

// A planned order MRP holds (Firm, or Planned inside the time fence) is open
// supply like a PO line or a job, but planning changes it itself.
describe("projectionsWithExpedites", () => {
  const expedite = (purchaseOrderLineId: string, periodId: string) => ({
    type: "Expedite" as const,
    periodId,
    purchaseOrderLineId,
    jobId: null,
    plannedOrderId: null
  });
  // p1..p5, stock below zero in p2 and p3 until the PO lands in p4
  const projections = [5, -5, -5, 5, 5];
  const lateOrder = // lands in p4
    poLine("pol-1", 10, "2026-10-28");

  it("covers to the end for an order landing after the last week", () => {
    expect(
      projectionsWithExpedites({
        projections: [5, -5, -5, -5, -5],
        periods: PERIODS,
        changeActions: [expedite("pol-1", "p2")],
        openOrders: [{ ...lateOrder, dueDate: "2026-12-14" }]
      })
    ).toEqual([5, 5, 5, 5, 5]);
  });

  it("leaves the projection alone for every action but Expedite", () => {
    expect(
      projectionsWithExpedites({
        projections,
        periods: PERIODS,
        changeActions: [{ ...expedite("pol-1", "p2"), type: "Defer" as const }],
        openOrders: [lateOrder]
      })
    ).toEqual(projections);
  });

  // Late within the tolerance: no Expedite, but the order still covers the
  // need, so it counts from the need week.
});

// Raising what MRP suggests must not earn a Defer on the next run. A
// Demand-Based Reorder order split into batches was dated all in the window's
// first week, while the reschedule check dates each PO line by the first
// demand it covers — the later batches were deferred as soon as they existed.
describe("Demand-Based Reorder batches raised as suggested", () => {
  it("get no Defer from the reschedule check", () => {
    const periods = [
      { id: "w1", startDate: "2026-10-11" },
      { id: "w2", startDate: "2026-10-18" },
      { id: "w3", startDate: "2026-10-25" },
      { id: "w4", startDate: "2026-11-01" },
      { id: "w5", startDate: "2026-11-08" }
    ];
    const demand = [25, 25, 25, 25, 0];
    let balance = 0;
    const projections = demand.map((quantity) => (balance -= quantity));
    const suggestions = computePlanningOrders({
      reorderingPolicy: "Demand-Based Reorder",
      periods,
      projections,
      todayDate: "2026-10-11",
      params: {
        reorderPoint: 0,
        reorderQuantity: 0,
        minimumOrderQuantity: 0,
        maximumOrderQuantity: 0,
        orderMultiple: 0,
        lotSize: 25,
        maximumInventoryQuantity: 0,
        demandAccumulationPeriod: 4,
        demandAccumulationSafetyStock: 0,
        leadTime: 0
      }
    });
    expect(suggestions).toHaveLength(4);

    const actions = deriveChangeActions({
      onHand: 0,
      demandPeriods: periods
        .map((p, i) => ({
          periodId: p.id,
          startDate: p.startDate,
          quantity: demand[i]!
        }))
        .filter((d) => d.quantity > 0),
      // the Order button writes each suggestion's due date as the line's
      // required date, which is its arrival date until a supplier promises one
      openOrders: suggestions.map((s, i) =>
        poLine(`line-${i + 1}`, s.quantity, s.dueDate)
      ),
      periods,
      policyFloor: 0,
      toleranceDays: TOLERANCE,
      todayDate: "2026-10-11"
    });
    expect(actions).toEqual([]);
  });
});

// The whole new-supply path for one item (`sizeRowSupply`): the change
// actions, then sizing on the adjusted projection, then the fold into an
// open order.
describe("new supply beside an order late within the tolerance", () => {
  const periods = [
    { id: "w0", startDate: "2026-10-04", endDate: "2026-10-10" },
    { id: "w1", startDate: "2026-10-11", endDate: "2026-10-17" },
    { id: "w2", startDate: "2026-10-18", endDate: "2026-10-24" },
    { id: "w3", startDate: "2026-10-25", endDate: "2026-10-31" }
  ];
  const today = "2026-10-06";

  function plan(demandPeriodId: string, poDue: string, raw: number[]) {
    const { changeActions, newSupply } = sizeRowSupply({
      kind: "Order",
      isProjectSegment: false,
      supersessionMode: null,
      quantityToOrder: 0,
      minimumReserveQuantity: 0,
      quantityOnHand: 0,
      onHand: 0,
      draws: [],
      periods,
      projections: raw,
      demandByPeriod: new Map([[demandPeriodId, 100]]),
      openOrders: [poLine("X", 100, poDue)],
      policy: {
        reorderingPolicy: "Demand-Based Reorder",
        reorderPoint: 0,
        reorderQuantity: 0,
        minimumOrderQuantity: 0,
        maximumOrderQuantity: 0,
        orderMultiple: 0,
        lotSize: 0,
        maximumInventoryQuantity: 0,
        demandAccumulationPeriod: 1,
        demandAccumulationSafetyStock: 0,
        leadTime: 0
      },
      preferredSupplierId: null,
      toleranceDays: TOLERANCE,
      todayDate: today
    });
    return { changeActions, merged: newSupply };
  }

  // A need of 100 this week, the PO for 100 landing next Sunday — 5 days,
  // inside the 7-day tolerance. MRP's weekly projection still books the PO in
  // next week, so this week read short by 100, sizing ordered 100 and the
  // fold made it "Increase from 100 to 200" for a need the PO already covers.
  it("suggests nothing for a need this week the PO covers a few days late", () => {
    const { changeActions, merged } = plan("w0", "2026-10-11", [-100, 0, 0, 0]);
    expect(changeActions).toEqual([]);
    expect(merged).toEqual([]);
  });
});

describe("the pull-in limit", () => {
  // Need 10 in p1 (Oct 5) and 10 in p4 (Oct 26). A Firm planned order of 10
  // lands Oct 26: 21 days after the first need.
  const firm = {
    plannedOrderId: "po-firm",
    orderType: "Buy" as const,
    quantity: 10,
    dueDate: "2026-10-26",
    requiresManualAction: false,
    supplierId: "sup-1"
  };
  const twoNeeds = (overrides: Partial<RowSizingInput> = {}) =>
    base({
      demandByPeriod: new Map([
        ["p1", 10],
        ["p4", 10]
      ]),
      projections: [-10, -10, -10, -10, -10],
      openOrders: [firm],
      ...overrides
    });

  it("pulls an order in from any distance when there is no limit", () => {
    const { changeActions, newSupply } = sizeRowSupply(twoNeeds());
    expect(changeActions).toMatchObject([
      { type: "Expedite", plannedOrderId: "po-firm", periodId: "p1" }
    ]);
    // the order's own week is left short, so it gets a new order
    expect(newSupply).toMatchObject([
      { type: "Order", periodId: "p4", suggestedQuantity: 10 }
    ]);
  });

  it("leaves an order further away than the limit on its date, and buys new for the earlier need", () => {
    const { changeActions, newSupply } = sizeRowSupply(
      twoNeeds({ pullInLimitDays: 14 })
    );
    expect(changeActions).toEqual([]);
    expect(newSupply).toMatchObject([
      { type: "Order", periodId: "p1", suggestedQuantity: 10 }
    ]);
  });

  it("still pulls in an order late by no more than the limit", () => {
    const late = poLine("pol-1", 10, "2026-10-19"); // 14 days after Oct 5
    const coverage = {
      onHand: 0,
      demandPeriods: [
        { periodId: "p1", startDate: "2026-10-05", quantity: 10 }
      ],
      openOrders: [late],
      periods: PERIODS,
      policyFloor: 0,
      toleranceDays: TOLERANCE,
      todayDate: TODAY
    };
    expect(
      deriveChangeActions({ ...coverage, pullInLimitDays: 14 })
    ).toMatchObject([{ type: "Expedite", purchaseOrderLineId: "pol-1" }]);
    expect(
      deriveChangeActions({ ...coverage, pullInLimitDays: 13 })
    ).toMatchObject([{ type: "Cancel", purchaseOrderLineId: "pol-1" }]);
  });

  it("still pulls in an order no new order could beat, past a long lead time", () => {
    // a 50-day lead time: a new order placed today lands Oct 31, after the
    // Firm order's Oct 26, so moving the Firm order is the only way
    const { changeActions, newSupply } = sizeRowSupply(
      base({
        demandByPeriod: new Map([["p1", 10]]),
        projections: [-10, -10, -10, 0, 0],
        openOrders: [firm],
        pullInLimitDays: 14,
        policy: { leadTime: 50 }
      })
    );
    expect(changeActions).toMatchObject([
      { type: "Expedite", plannedOrderId: "po-firm" }
    ]);
    expect(newSupply).toEqual([]);
  });

  it("still pulls in the order the time fence moved, which no new order could beat", () => {
    // the fence lets a new order arrive from p4 (Oct 26) at the earliest:
    // the held order MRP planned at the fence end is the need's only cover
    const { changeActions, newSupply } = sizeRowSupply(
      base({
        demandByPeriod: new Map([["p1", 10]]),
        projections: [-10, -10, -10, 0, 0],
        openOrders: [firm],
        pullInLimitDays: 14,
        earliestNewSupplyIndex: 3
      })
    );
    expect(changeActions).toMatchObject([
      { type: "Expedite", plannedOrderId: "po-firm" }
    ]);
    expect(newSupply).toEqual([]);
  });

  it("still pulls in the order the time fence moved when today is mid-week", () => {
    // Wednesday Oct 7: the fence ends Oct 21, a new order lands Oct 28 at the
    // earliest (lead time 7), inside the week of p4. The held order MRP put
    // there is the need's only cover, not a spare to Cancel.
    const { changeActions, newSupply } = sizeRowSupply(
      base({
        todayDate: "2026-10-07",
        demandByPeriod: new Map([["p1", 10]]),
        projections: [-10, -10, -10, 0, 0],
        openOrders: [{ ...firm, dueDate: "2026-10-28" }],
        pullInLimitDays: 14,
        policy: { leadTime: 7 },
        earliestNewSupplyIndex: 3,
        earliestNewSupplyDate: "2026-10-28"
      })
    );
    expect(changeActions).toMatchObject([
      { type: "Expedite", plannedOrderId: "po-firm" }
    ]);
    expect(newSupply).toEqual([]);
  });

  it("leaves held orders past the limit to their own weeks: spares are deferred or cancelled, never expedited", () => {
    // need 10 in p1, 10 in p4; Firm 10s on Oct 26, Oct 26 and Nov 2
    const held = (id: string, dueDate: string) => ({
      ...firm,
      plannedOrderId: id,
      dueDate
    });
    const { changeActions, newSupply } = sizeRowSupply(
      twoNeeds({
        pullInLimitDays: 14,
        projections: [-10, -10, -10, 0, 10],
        openOrders: [
          held("a", "2026-10-26"),
          held("b", "2026-10-26"),
          held("c", "2026-11-02")
        ]
      })
    );
    expect(newSupply).toMatchObject([
      { type: "Order", periodId: "p1", suggestedQuantity: 10 }
    ]);
    expect(changeActions.map((a) => [a.type, a.plannedOrderId])).toEqual([
      ["Cancel", "b"],
      ["Cancel", "c"]
    ]);
  });

  it("reads a limit under the tolerance as the tolerance", () => {
    // tolerance 30: a PO line 21 days late is on time, whatever the limit
    const { changeActions, newSupply } = sizeRowSupply(
      base({
        demandByPeriod: new Map([["p1", 10]]),
        projections: [-10, -10, 0, 0, 0],
        openOrders: [poLine("pol-1", 10, "2026-10-26")],
        toleranceDays: 30,
        pullInLimitDays: 14
      })
    );
    expect(changeActions).toEqual([]);
    expect(newSupply).toEqual([]);
  });

  it("dates an order past the limit by the need of its own week", () => {
    const pullIn = {
      limitDays: 14,
      todayDate: TODAY,
      earliestNewArrival: TODAY
    };
    const needs = firstNeedPeriodByOrder({
      onHand: 0,
      demandPeriods: [
        { periodId: "p1", startDate: "2026-10-05", quantity: 10 },
        { periodId: "p4", startDate: "2026-10-26", quantity: 10 }
      ],
      openOrders: [firm],
      periods: PERIODS,
      policyFloor: 0,
      pullIn
    });
    expect(needs.get("po-firm")).toBe("p4");
  });
});

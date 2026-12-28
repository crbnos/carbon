// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { PlannedOrderChange } from "./planned-order-write.ts";
import type { PlanningActionChange } from "./planning-action-write.ts";
import {
  addPlannedOrderWrites,
  countPlanItems,
  errorMessageOf,
  failedPlanningRunOutcome,
  NO_PLANNED_ORDER_WRITES,
  planningRunOutcome
} from "./planning-run-log.ts";

const change = (
  plannedOrderId: string,
  change: PlannedOrderChange["change"]
): PlannedOrderChange => ({
  change,
  plannedOrderId,
  itemId: "item",
  locationId: "location",
  planningSegmentId: "",
  orderType: "Make",
  quantity: 5,
  scrapQuantity: 0,
  dueDate: "2289-01-08",
  releaseDate: "2289-01-01",
  supplierId: null,
  previousQuantity: null,
  previousScrapQuantity: null,
  previousDueDate: null,
  previousReleaseDate: null,
  previousSupplierId: null
});

const actionChange = (
  planningActionId: string,
  change: PlanningActionChange["change"],
  routine = false
): PlanningActionChange => ({
  change,
  planningActionId,
  itemId: "item",
  locationId: "location",
  planningSegmentId: "",
  type: "Expedite",
  status: "Open",
  suggestedQuantity: 5,
  suggestedDate: "2289-01-08",
  latestOrderDate: null,
  supplierId: null,
  plannedOrderId: "po",
  jobId: null,
  purchaseOrderLineId: null,
  policyName: null,
  reason: null,
  routine,
  fieldChanges: null
});

const ZERO = {
  itemCount: 0,
  plannedOrdersCreated: 0,
  plannedOrdersUpdated: 0,
  plannedOrdersDeleted: 0,
  planningActionsCreated: 0,
  planningActionsUpdated: 0,
  planningActionsDeleted: 0
};

describe("planningRunOutcome", () => {
  // attempt 1's plan committed, then a newer run saved before attempt 2
  it("a skipped run is Skipped, with the planned orders earlier attempts committed and no worklist", () => {
    expect(
      planningRunOutcome({
        skipped: true,
        itemCount: 1,
        plannedOrders: {
          ...NO_PLANNED_ORDER_WRITES,
          deleted: 1,
          changes: [change("a", "Deleted")]
        }
      })
    ).toEqual({
      ...ZERO,
      itemCount: 1,
      plannedOrdersDeleted: 1,
      status: "Skipped",
      errorMessage: null,
      openActionCount: null,
      plannedOrderChanges: [change("a", "Deleted")],
      planningActionChanges: []
    });
  });

  it("a run that wrote its worklist is Succeeded and counts the open actions", () => {
    expect(
      planningRunOutcome({
        skipped: false,
        itemCount: 3,
        plannedOrders: {
          created: 2,
          updated: 1,
          deleted: 0,
          changes: [change("a", "Created")],
          cascadedActionChanges: []
        },
        actions: {
          inserted: 4,
          updated: 0,
          deleted: 1,
          changes: [],
          openActionCount: 7
        }
      })
    ).toEqual({
      status: "Succeeded",
      errorMessage: null,
      openActionCount: 7,
      plannedOrderChanges: [change("a", "Created")],
      planningActionChanges: [],
      itemCount: 3,
      plannedOrdersCreated: 2,
      plannedOrdersUpdated: 1,
      plannedOrdersDeleted: 0,
      planningActionsCreated: 4,
      planningActionsUpdated: 0,
      planningActionsDeleted: 1
    });
  });

  // The planned orders saved, then a newer run wrote the worklist first: the
  // open actions are that run's, so this row does not count them.
  it("a run whose worklist a newer run pre-empted keeps its order counts but no worklist", () => {
    expect(
      planningRunOutcome({
        skipped: false,
        itemCount: 3,
        plannedOrders: { ...NO_PLANNED_ORDER_WRITES, created: 2, updated: 1 },
        actions: null
      })
    ).toMatchObject({
      status: "Succeeded",
      openActionCount: null,
      plannedOrdersCreated: 2,
      planningActionsCreated: 0,
      planningActionsUpdated: 0,
      planningActionsDeleted: 0
    });
  });

  // a deleted planned order takes its change action with it (the foreign
  // key cascades), so the worklist's diff never sees that action go
  it("counts the actions a deleted planned order took with it, before routine updates", () => {
    const outcome = planningRunOutcome({
      skipped: false,
      itemCount: 1,
      plannedOrders: {
        ...NO_PLANNED_ORDER_WRITES,
        deleted: 1,
        changes: [change("po", "Deleted")],
        cascadedActionChanges: [actionChange("x", "Deleted")]
      },
      actions: {
        inserted: 1,
        updated: 1,
        deleted: 0,
        changes: [
          actionChange("n", "Created"),
          actionChange("r", "Updated", true)
        ],
        openActionCount: 1
      }
    });
    expect(outcome.planningActionsDeleted).toBe(1);
    expect(
      outcome.planningActionChanges.map((c) => c.planningActionId)
    ).toEqual(["n", "x", "r"]);
  });
});

describe("failedPlanningRunOutcome", () => {
  // the plan commits before the worklist write, which can still throw
  it("is Failed with the error's message and the planned orders it committed, but no worklist", () => {
    expect(
      failedPlanningRunOutcome(new Error("worklist failed"), {
        itemCount: 2,
        plannedOrders: {
          ...NO_PLANNED_ORDER_WRITES,
          created: 1,
          changes: [change("a", "Created")]
        }
      })
    ).toEqual({
      ...ZERO,
      itemCount: 2,
      plannedOrdersCreated: 1,
      status: "Failed",
      errorMessage: "worklist failed",
      openActionCount: null,
      plannedOrderChanges: [change("a", "Created")],
      planningActionChanges: []
    });
  });
});

describe("addPlannedOrderWrites", () => {
  // attempt 1 inserted the orders and lost the worklist write; attempt 2
  // found them present and changed one
  it("sums two attempts' counts and keeps the earlier attempt's changes first", () => {
    expect(
      addPlannedOrderWrites(
        {
          created: 1,
          updated: 0,
          deleted: 0,
          changes: [change("a", "Created")],
          cascadedActionChanges: []
        },
        {
          created: 0,
          updated: 1,
          deleted: 0,
          changes: [change("a", "Updated")],
          cascadedActionChanges: [actionChange("x", "Deleted")]
        }
      )
    ).toEqual({
      created: 1,
      updated: 1,
      deleted: 0,
      changes: [change("a", "Created"), change("a", "Updated")],
      cascadedActionChanges: [actionChange("x", "Deleted")]
    });
  });
});

describe("countPlanItems", () => {
  it("counts an item once across forecasts and planned orders", () => {
    expect(
      countPlanItems({
        demandForecastUpserts: [{ itemId: "A" }, { itemId: "A" }],
        plannedOrders: [{ itemId: "A" }, { itemId: "B" }]
      })
    ).toBe(2);
  });
});

describe("errorMessageOf", () => {
  it("stringifies a thrown value", () => {
    expect(errorMessageOf("boom")).toBe("boom");
  });

  // Supabase JS returns a PostgREST failure as a plain object, which the
  // run throws as it came
  it("keeps the message of a plain error object", () => {
    expect(
      errorMessageOf({ message: "permission denied", code: "42501" })
    ).toBe("permission denied");
  });
});

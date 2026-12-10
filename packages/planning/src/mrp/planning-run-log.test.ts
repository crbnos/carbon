// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  addPlannedOrderWrites,
  countPlanItems,
  errorMessageOf,
  failedPlanningRunOutcome,
  planningRunOutcome
} from "./planning-run-log.ts";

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
  it("a skipped run is Skipped, with no counts and no worklist", () => {
    expect(planningRunOutcome({ skipped: true })).toEqual({
      ...ZERO,
      status: "Skipped",
      errorMessage: null,
      worklistSaved: false
    });
  });

  it("a run that wrote its worklist is Succeeded and counts the open actions", () => {
    expect(
      planningRunOutcome({
        skipped: false,
        itemCount: 3,
        plannedOrders: { created: 2, updated: 1, deleted: 0 },
        actions: { inserted: 4, updated: 0, deleted: 1 }
      })
    ).toEqual({
      status: "Succeeded",
      errorMessage: null,
      worklistSaved: true,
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
        plannedOrders: { created: 2, updated: 1, deleted: 0 },
        actions: null
      })
    ).toMatchObject({
      status: "Succeeded",
      worklistSaved: false,
      plannedOrdersCreated: 2,
      planningActionsCreated: 0,
      planningActionsUpdated: 0,
      planningActionsDeleted: 0
    });
  });
});

describe("failedPlanningRunOutcome", () => {
  it("is Failed with the error's message, no counts and no worklist", () => {
    expect(failedPlanningRunOutcome(new Error("lock timeout"))).toEqual({
      ...ZERO,
      status: "Failed",
      errorMessage: "lock timeout",
      worklistSaved: false
    });
  });
});

describe("addPlannedOrderWrites", () => {
  // attempt 1 inserted the orders and lost the worklist write; attempt 2
  // found them present and changed one
  it("sums two attempts' counts", () => {
    expect(
      addPlannedOrderWrites(
        { created: 40, updated: 0, deleted: 0 },
        { created: 0, updated: 1, deleted: 0 }
      )
    ).toEqual({ created: 40, updated: 1, deleted: 0 });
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

  it("is 0 for an empty plan", () => {
    expect(
      countPlanItems({ demandForecastUpserts: [], plannedOrders: [] })
    ).toBe(0);
  });
});

describe("errorMessageOf", () => {
  it("keeps an Error's message", () => {
    expect(errorMessageOf(new Error("the lock timed out"))).toBe(
      "the lock timed out"
    );
  });

  it("stringifies a thrown value", () => {
    expect(errorMessageOf("boom")).toBe("boom");
  });
});

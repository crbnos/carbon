// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { countPlanItems, errorMessageOf } from "./planning-run-log.ts";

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

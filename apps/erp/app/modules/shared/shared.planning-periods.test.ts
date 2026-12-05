// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Actor } from "@carbon/api/service-fn.server";
import { expectRefusal } from "@carbon/testing/result";
import { apiKey, employee, testContext } from "@tests/helpers/test-context";
import { describe, expect, it } from "vitest";
import { getPlanningPeriods } from "~/modules/shared/shared.server";

// It adds missing weeks to the calendar as the system, so a caller the
// planning screens would turn away must be refused before anything runs.
const read = (actor: Actor) =>
  getPlanningPeriods(testContext({ actor }), { locationId: "loc-1" });

describe("getPlanningPeriods", () => {
  it.each([
    ["a user who views another module", employee({ sales: ["view"] })],
    [
      "a user who views a production page with no planning weeks",
      employee({ "production.jobs": ["view"] })
    ],
    ["an API key that views no planning screen", apiKey({ sales: ["view"] })]
  ])("refuses %s", async (_case, actor) => {
    const result = await read(actor);
    expect(expectRefusal(result).category).toBe("forbidden");
  });

  it.each([
    "production.materialPlanning",
    "production.demandForecasts",
    "purchasing.materialPlanning",
    "parts.tools"
  ])("lets a %s viewer past the refusal", async (page) => {
    const result = await read(employee({ [page]: ["view"] }));
    expect(result.isErr() && result.error.category).not.toBe("forbidden");
  });
});

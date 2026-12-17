// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { testContext } from "@tests/helpers/test-context";
import { describe, expect, it } from "vitest";
import { changedPlanningActions } from "~/modules/production/production.service";

describe("changedPlanningActions", () => {
  const ctx = testContext();

  it("is a conflict when every action changed since the page loaded", () => {
    expect(
      changedPlanningActions(ctx, { data: [], error: null }, 1, "dismiss")
    ).toMatchObject({ category: "conflict" });
  });

  it("counts what changed of what was requested", () => {
    expect(
      changedPlanningActions(
        ctx,
        { data: [{ id: "pa1" }], error: null },
        2,
        "dismiss"
      )
    ).toEqual({ changed: 1, requested: 2 });
  });
});

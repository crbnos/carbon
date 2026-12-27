// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { reworkJobValidator } from "./production.models";

const job = {
  itemId: "item_fan",
  quantity: 3,
  scrapQuantity: 0,
  unitOfMeasureCode: "EA",
  locationId: "loc_1",
  deadlineType: "No Deadline" as const,
  units: JSON.stringify([
    { trackedEntityId: "te_1", locationId: "loc_1", quantity: 1 },
    { trackedEntityId: "te_lot", locationId: "loc_1", quantity: 2 }
  ])
};

const issues = (input: Record<string, unknown>) => {
  const result = reworkJobValidator.safeParse(input);
  return result.success
    ? []
    : result.error.issues.map((issue) => issue.message);
};

describe("reworkJobValidator", () => {
  it("takes units that add up to the job's quantity", () => {
    expect(issues(job)).toEqual([]);
  });

  it("refuses units that do not add up to the job's quantity", () => {
    expect(issues({ ...job, quantity: 4 })).toContain(
      "The units must add up to the job's quantity"
    );
  });

  it("refuses a rework job with no units", () => {
    expect(issues({ ...job, units: "[]" })).toContain(
      "Pick the units to rework"
    );
  });

  it("refuses a unit with no quantity", () => {
    expect(
      issues({
        ...job,
        quantity: 0.5,
        units: JSON.stringify([{ locationId: "loc_1", quantity: 0 }])
      })
    ).toContain("Quantity must be greater than zero");
  });

  it("refuses a rework job that completes to a project", () => {
    expect(
      issues({ ...job, projectId: "proj_1", consumeToProject: "on" })
    ).toContain("A rework job returns its units to stock");
  });
});

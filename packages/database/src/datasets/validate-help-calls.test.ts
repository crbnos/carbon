// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { satellite } from "./data/satellite/index.ts";
import type { Dataset, HelpCallSpec } from "./types.ts";
import { validateDataset } from "./validate.ts";

// Only the help call array is replaced: the dataset holds functions
// structuredClone refuses.
function withHelpCalls(helpCalls: HelpCallSpec[]): Dataset {
  return { ...satellite, production: { ...satellite.production, helpCalls } };
}

const helpCallViolations = (dataset: Dataset) =>
  validateDataset(dataset).filter(
    (v) => v.includes("helpCalls") || v.includes("help call")
  );

const OPEN: HelpCallSpec = {
  reason: "Need a supervisor",
  job: "in-progress",
  operationOrder: 1,
  status: "Open"
};

describe("help call seeds", () => {
  it("accepts the satellite help calls", () => {
    expect(helpCallViolations(satellite)).toEqual([]);
  });

  it("rejects a reason that forwards instead of making a call", () => {
    const violations = helpCallViolations(
      withHelpCalls([
        ...satellite.production.helpCalls,
        { ...OPEN, reason: "Need a tool", status: "Resolved" }
      ])
    );
    expect(violations).toEqual([
      expect.stringContaining('"Need a tool" is not a seeded Call reason')
    ]);
  });

  it("rejects a second active call for one reason at one station", () => {
    const violations = helpCallViolations(
      withHelpCalls([
        ...satellite.production.helpCalls,
        OPEN,
        { ...OPEN, status: "Acknowledged" }
      ])
    );
    expect(violations).toEqual([
      expect.stringContaining('a second active "Need a supervisor" call')
    ]);
  });

  it("names every status a dataset leaves out", () => {
    const violations = helpCallViolations(withHelpCalls([OPEN]));
    expect(violations).toHaveLength(3);
  });
});

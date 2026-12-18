// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  cumulativeLeadTimes,
  type LeadTimeItem
} from "./cumulative-lead-time.ts";

const make = (leadTime: number): LeadTimeItem => ({
  leadTime,
  replenishmentSystem: "Make"
});
const buy = (leadTime: number): LeadTimeItem => ({
  leadTime,
  replenishmentSystem: "Buy"
});

describe("cumulativeLeadTimes", () => {
  it("stops at a bought item even when it has a make method", () => {
    const result = cumulativeLeadTimes(
      new Map([
        ["RESOLD", buy(10)],
        ["PART", make(40)]
      ]),
      [{ parentItemId: "RESOLD", childItemId: "PART" }]
    );
    expect(result.get("RESOLD")).toBe(10);
  });

  it("counts a sub-assembly used twice once on the longest path", () => {
    const result = cumulativeLeadTimes(
      new Map([
        ["TOP", make(2)],
        ["LEFT", make(3)],
        ["RIGHT", make(9)],
        ["SHARED", make(4)]
      ]),
      [
        { parentItemId: "TOP", childItemId: "LEFT" },
        { parentItemId: "TOP", childItemId: "RIGHT" },
        { parentItemId: "LEFT", childItemId: "SHARED" },
        { parentItemId: "RIGHT", childItemId: "SHARED" }
      ]
    );
    // TOP 2 + RIGHT 9 + SHARED 4
    expect(result.get("TOP")).toBe(15);
  });

  it("gives a cycle the same totals whichever item the walk starts from", () => {
    const edges = [
      { parentItemId: "A", childItemId: "B" },
      { parentItemId: "B", childItemId: "A" }
    ];
    const aFirst = cumulativeLeadTimes(
      new Map([
        ["A", make(5)],
        ["B", make(7)]
      ]),
      edges
    );
    const bFirst = cumulativeLeadTimes(
      new Map([
        ["B", make(7)],
        ["A", make(5)]
      ]),
      edges
    );
    expect(aFirst).toEqual(bFirst);
    expect(aFirst.get("A")).toBe(12);
    expect(aFirst.get("B")).toBe(12);
  });
});

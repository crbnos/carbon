// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { assemblyBarItems, issuedForUnit } from "./assembly";

describe("issuedForUnit", () => {
  // 4 bolts a unit; the job has issued 10, so units 0 and 1 took 4 each and
  // unit 2 has the 2 left.
  it.each([
    [0, 4],
    [1, 4],
    [2, 2],
    [3, 0]
  ])("unit %i of a job-wide issue has its own share", (unitIndex, issued) => {
    expect(
      issuedForUnit(
        { quantity: 4, quantityIssued: 10 },
        { unitIndex, issuedIsPerUnit: false }
      )
    ).toEqual({ required: 4, issued, fullyIssued: issued >= 4 });
  });

  it("a part issued to this unit shows what was issued, whatever the unit", () => {
    expect(
      issuedForUnit(
        { quantity: 1, quantityIssued: 1 },
        { unitIndex: 5, issuedIsPerUnit: true }
      )
    ).toEqual({ required: 1, issued: 1, fullyIssued: true });
  });

  it("a backflushed part follows the step that owns it", () => {
    expect(
      issuedForUnit(
        { quantity: 4, quantityIssued: 0 },
        { unitIndex: 0, issuedIsPerUnit: false, issuedOverride: 4 }
      )
    ).toEqual({ required: 4, issued: 4, fullyIssued: true });
  });

  it("a part added on the floor shows all that was issued and is never fully issued", () => {
    expect(
      issuedForUnit(
        { quantity: 0, quantityIssued: 3 },
        { unitIndex: 2, issuedIsPerUnit: false }
      )
    ).toEqual({ required: 0, issued: 3, fullyIssued: false });
  });
});

describe("assemblyBarItems", () => {
  it("groups a sub-assembly's steps into one entry where its first step is", () => {
    const header: Record<string, string | null> = {
      a: null,
      b: "sub",
      c: null,
      d: "sub"
    };
    expect(assemblyBarItems(["a", "b", "c", "d"], (s) => header[s]!)).toEqual([
      { kind: "step", index: 0 },
      { kind: "subAssembly", headerId: "sub", indices: [1, 3] },
      { kind: "step", index: 2 }
    ]);
  });
});

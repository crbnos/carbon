// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { canAssign, expectedClauseRightType, rendersAsText, t } from "./types";

const stringList = t.list({ kind: "primitive", of: "string" });

describe("canAssign", () => {
  it("accepts identical types", () => {
    expect(canAssign(t.string, t.string)).toBe(true);
    expect(canAssign(t.entity("job"), t.entity("job"))).toBe(true);
    expect(canAssign(stringList, stringList)).toBe(true);
  });

  it("rejects mismatched types", () => {
    expect(canAssign(t.string, t.number)).toBe(false);
    expect(canAssign(t.entity("job"), t.entity("item"))).toBe(false);
  });

  it("does not let batching bridge a list of the wrong element type", () => {
    expect(canAssign(stringList, t.number, { batching: true })).toBe(false);
  });
});

describe("expectedClauseRightType", () => {
  it("unwraps a list for contains", () => {
    expect(expectedClauseRightType(stringList, "contains")).toEqual(t.string);
  });

  it("leaves a list alone for every other operator", () => {
    expect(expectedClauseRightType(stringList, "eq")).toEqual(stringList);
  });
});

describe("rendersAsText", () => {
  // A record prints as its readable id, which is what "…for SO000123" means, and is
  // what a notification body turns into a link.
  it("accepts a list of primitives", () => {
    expect(rendersAsText(t.list({ kind: "primitive", of: "string" }))).toBe(
      true
    );
  });

  // A run of ids in a sentence has no good reading.
  it("refuses a list of records", () => {
    expect(rendersAsText(t.list({ kind: "entity", of: "salesOrder" }))).toBe(
      false
    );
  });
});

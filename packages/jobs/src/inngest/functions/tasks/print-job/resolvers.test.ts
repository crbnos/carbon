// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { partialIdTagRefusal } from "./resolvers";

// A refusal, not a failed read: the print queue records it as the print's
// failure, and the Print Manager says why nothing printed.
describe("partialIdTagRefusal", () => {
  it("prints an Active tag", () => {
    expect(
      partialIdTagRefusal({ partialIdTagId: "PT000042", status: "Active" })
    ).toBeNull();
  });

  it("refuses a void tag, by its number", () => {
    expect(
      partialIdTagRefusal({ partialIdTagId: "PT000042", status: "Void" })
    ).toBe("Partial ID tag PT000042 is void");
  });

  // Deleting a job deletes its tags; their print requests stay.
  it("refuses a tag that no longer exists", () => {
    expect(partialIdTagRefusal(undefined)).toBe(
      "The partial ID tag no longer exists"
    );
  });
});

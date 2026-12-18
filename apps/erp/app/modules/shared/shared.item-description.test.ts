// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { takesItemDescription } from "~/modules/shared/shared.service";

// A line added without the form (API, MCP, planning) must still name its part.
describe("takesItemDescription", () => {
  it.each([
    ["no description", { itemId: "part" }],
    ["a null description", { itemId: "part", description: null }],
    ["an empty description", { itemId: "part", description: "" }],
    ["a blank description", { itemId: "part", description: "   " }]
  ])("takes the item's name for a line with %s", (_, line) => {
    expect(takesItemDescription(line)).toBe(true);
  });

  it("keeps a description the line was sent", () => {
    expect(
      takesItemDescription({ itemId: "part", description: "Cut to 40 mm" })
    ).toBe(false);
  });

  it("leaves a line with no item as it was sent", () => {
    expect(takesItemDescription({ itemId: null, description: "" })).toBe(false);
  });
});

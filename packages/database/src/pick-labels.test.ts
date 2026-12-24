// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { pickLabelRefusalOf } from "./pick-labels";

// The MES button shows by this rule and the read refuses by it, so a line
// never shows a button whose label the download refuses.
describe("pickLabelRefusalOf", () => {
  it("names why a line has no pick label, and none for a picked line on a live list", () => {
    const cases = [
      [{ status: "Picked", quantityPicked: 2 }, "In Progress"],
      [{ status: "Short", quantityPicked: 1 }, "Completed"],
      [{ status: "Cancelled", quantityPicked: 2 }, "In Progress"],
      // Cancelling a list leaves its lines' statuses as they were.
      [{ status: "Picked", quantityPicked: 2 }, "Cancelled"],
      [{ status: "Pending", quantityPicked: 0 }, "In Progress"]
    ] as const;
    expect(
      cases.map(([line, listStatus]) => pickLabelRefusalOf(line, listStatus))
    ).toEqual([
      null,
      null,
      "line-cancelled",
      "list-cancelled",
      "nothing-picked"
    ]);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { accountMappingChanges } from "./settings.utils";

// Two accounts are mapped; a third, "supplies", is not.
const saved = new Map([
  ["receivables", { externalId: "qb-1" }],
  ["sales", { externalId: "qb-2" }]
]);

describe("what a save of the Account Mapping tab sends", () => {
  it("clears a mapped account whose pick was cleared", () => {
    expect(accountMappingChanges({ receivables: "" }, saved)).toEqual({
      mapped: [],
      cleared: ["receivables"]
    });
  });

  it("sends nothing for an unmapped account picked and cleared again", () => {
    expect(accountMappingChanges({ supplies: "" }, saved)).toEqual({
      mapped: [],
      cleared: []
    });
  });

  it("sends nothing for a pick equal to the saved mapping", () => {
    expect(accountMappingChanges({ sales: "qb-2" }, saved)).toEqual({
      mapped: [],
      cleared: []
    });
  });

  it("maps new and changed picks beside the clears", () => {
    expect(
      accountMappingChanges(
        { receivables: "qb-9", sales: "", supplies: "qb-3" },
        saved
      )
    ).toEqual({
      mapped: [
        { accountId: "receivables", externalId: "qb-9" },
        { accountId: "supplies", externalId: "qb-3" }
      ],
      cleared: ["sales"]
    });
  });
});

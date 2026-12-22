// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { accountMappingChanges, shownAccountPick } from "./mapping-changes";

// Two accounts are mapped; a third, "supplies", is not.
const saved = new Map([
  ["receivables", { externalId: "qb-1" }],
  ["sales", { externalId: "qb-2" }]
]);

describe("what a save of the Account Mapping tab sends", () => {
  it("clears a mapped account whose pick was cleared, naming the account it was read as", () => {
    expect(
      accountMappingChanges(
        { receivables: { externalId: "", from: "qb-1" } },
        saved
      )
    ).toEqual({
      mapped: [],
      cleared: [{ accountId: "receivables", externalId: "qb-1" }]
    });
  });

  it("sends nothing for an unmapped account picked and cleared again", () => {
    expect(
      accountMappingChanges({ supplies: { externalId: "", from: null } }, saved)
    ).toEqual({ mapped: [], cleared: [] });
  });

  it("sends nothing for a pick equal to the saved mapping", () => {
    expect(
      accountMappingChanges(
        { sales: { externalId: "qb-2", from: "qb-2" } },
        saved
      )
    ).toEqual({ mapped: [], cleared: [] });
  });

  it("maps new and changed picks beside the clears", () => {
    expect(
      accountMappingChanges(
        {
          receivables: { externalId: "qb-9", from: "qb-1" },
          sales: { externalId: "", from: "qb-2" },
          supplies: { externalId: "qb-3", from: null }
        },
        saved
      )
    ).toEqual({
      mapped: [
        { accountId: "receivables", externalId: "qb-9" },
        { accountId: "supplies", externalId: "qb-3" }
      ],
      cleared: [{ accountId: "sales", externalId: "qb-2" }]
    });
  });

  // Match by code, or a reload after another person's save, mapped the
  // account after the pick: the pick must not clear or replace what is saved.
  it("sends nothing for a pick made before the account's mapping changed", () => {
    expect(
      accountMappingChanges(
        {
          receivables: { externalId: "", from: null },
          sales: { externalId: "qb-7", from: "qb-5" }
        },
        saved
      )
    ).toEqual({ mapped: [], cleared: [] });
  });
});

describe("the provider account a row shows", () => {
  it("shows the pick while the saved mapping is the one it was made on", () => {
    expect(shownAccountPick({ externalId: "", from: "qb-1" }, "qb-1")).toBe("");
  });

  it("shows the saved mapping once it changed after the pick", () => {
    expect(shownAccountPick({ externalId: "", from: null }, "qb-1")).toBe(
      "qb-1"
    );
  });

  it("shows the saved mapping, or nothing, without a pick", () => {
    expect([
      shownAccountPick(undefined, "qb-1"),
      shownAccountPick(undefined, null)
    ]).toEqual(["qb-1", ""]);
  });
});

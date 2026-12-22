// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { accountMappingBulkUpsertValidator } from "./settings.models";

const intent = "bulk-upsert-account-mappings";
const mapping = JSON.stringify({ accountId: "a1", externalId: "qb-1" });

describe("the Account Mapping tab's save", () => {
  // Match by code and AI suggest confirm through this save and send no clears.
  it("accepts mappings with no cleared accounts", () => {
    expect(
      accountMappingBulkUpsertValidator.safeParse({ intent, mappings: mapping })
        .data
    ).toEqual({
      intent,
      mappings: [{ accountId: "a1", externalId: "qb-1" }],
      clearAccountIds: []
    });
  });

  it("accepts cleared accounts with no mappings", () => {
    expect(
      accountMappingBulkUpsertValidator.safeParse({
        intent,
        clearAccountIds: ["a1", "a2"]
      }).data
    ).toEqual({ intent, mappings: [], clearAccountIds: ["a1", "a2"] });
  });

  it("refuses a save that changes nothing", () => {
    expect(
      accountMappingBulkUpsertValidator.safeParse({ intent }).error?.issues
    ).toMatchObject([{ message: "No account mappings to save" }]);
  });

  it("refuses a save that maps and clears the same account", () => {
    expect(
      accountMappingBulkUpsertValidator.safeParse({
        intent,
        mappings: mapping,
        clearAccountIds: "a1"
      }).error?.issues
    ).toMatchObject([
      { message: "An account cannot be mapped and cleared in the same save" }
    ]);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { dependencyRemoteIds } from "./accounting-pull-sweep";

describe("dependencyRemoteIds", () => {
  // A QuickBooks payment whose first line settles a QuickBooks-only invoice
  // was dropped whole although its second line settles a Carbon invoice.
  it("keeps every document a payment settles, the first and the rest", () => {
    expect(
      dependencyRemoteIds({
        entityType: "invoice",
        remoteId: "130",
        alsoRemoteIds: ["203"]
      })
    ).toEqual(["130", "203"]);
  });
});

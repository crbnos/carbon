// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { getPrintPermissions } from "./registry";

// The print task reads as the service role: the page the print route checks is
// all that keeps a label's job and customer from someone who may not see them.
describe("getPrintPermissions", () => {
  it("printing a pick label needs the page that owns picking list lines", () => {
    expect(getPrintPermissions("PickingListLine")).toEqual([
      "inventory.pickingLists"
    ]);
  });
});

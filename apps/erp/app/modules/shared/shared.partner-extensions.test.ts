// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { latestPartnerExtensions } from "./shared.service";

describe("latestPartnerExtensions", () => {
  const rows = [
    {
      entityId: "partner_1",
      ext: {
        addressLine1: "1 Mill Road",
        city: "Leeds",
        paymentTermId: "net30"
      }
    },
    { entityId: "partner_1", ext: { addressLine1: "2 Dock Street" } },
    { entityId: "partner_2", ext: { city: "Hull" } }
  ];

  it("writes one row per partner", () => {
    expect(latestPartnerExtensions(rows, false)).toHaveLength(2);
  });

  it("takes the address whole from the last row with one", () => {
    const [first] = latestPartnerExtensions(rows, false);
    expect(first?.ext.addressLine1).toBe("2 Dock Street");
    expect(first?.ext.city).toBeUndefined();
  });

  it("keeps a cell the later row leaves blank when saved values are kept", () => {
    const [first] = latestPartnerExtensions(rows, true);
    expect(first?.ext.addressLine1).toBe("2 Dock Street");
    expect(first?.ext.city).toBe("Leeds");
  });

  it("takes other columns from the last row that filled them", () => {
    const [first] = latestPartnerExtensions(rows, false);
    expect(first?.ext.paymentTermId).toBe("net30");
  });
});

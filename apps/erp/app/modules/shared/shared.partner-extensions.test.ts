// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { latestPartnerExtensions, mergeTaxRecords } from "./shared.service";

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

describe("mergeTaxRecords", () => {
  it("keeps one record per partner: the last Tax ID set and the last tax code set", () => {
    expect(
      mergeTaxRecords([
        { entityId: "p1", taxId: "DE123", taxCodeId: "tc_a", keepTaxId: false },
        { entityId: "p2", taxId: null, keepTaxId: true },
        { entityId: "p1", taxId: null, taxCodeId: "tc_b", keepTaxId: true }
      ])
    ).toEqual([
      { entityId: "p1", taxId: "DE123", taxCodeId: "tc_b", keepTaxId: false },
      { entityId: "p2", taxId: null, keepTaxId: true }
    ]);
  });

  it("keeps the saved Tax ID only when no row for the partner sets one", () => {
    expect(
      mergeTaxRecords([
        { entityId: "p1", taxId: null, taxCodeId: "tc_a", keepTaxId: true },
        { entityId: "p1", taxId: null, taxCodeId: null, keepTaxId: true }
      ])
    ).toEqual([
      { entityId: "p1", taxId: null, taxCodeId: "tc_a", keepTaxId: true }
    ]);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { taxMappingRateMismatch } from "./settings.service";

describe("taxMappingRateMismatch", () => {
  // Live: an 8.25% code mapped to QuickBooks' 8% California rate saved, then
  // every invoice using it parked.
  it("refuses a provider rate that charges another percentage, naming both", () => {
    expect(
      taxMappingRateMismatch([
        {
          codeName: "CA 8%",
          charged: 0.08,
          direction: "sales",
          option: { name: "California", rate: 0.08 }
        },
        {
          codeName: "TX – Houston",
          charged: 0.0825,
          direction: "sales",
          option: { name: "California", rate: 0.08 }
        }
      ])
    ).toBe(
      "TX – Houston charges 8.25% and California charges 8%. Map it to a sales rate of 8.25%."
    );
  });

  it("accepts rates that charge the same percentage, float noise included", () => {
    expect(
      taxMappingRateMismatch([
        {
          codeName: "Combined",
          charged: 0.15000000000000002,
          direction: "purchase",
          option: { name: "15%", rate: 0.15 }
        }
      ])
    ).toBeNull();
  });
});

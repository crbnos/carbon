// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import type { Accounting } from "../../../../core/types";
import { mapItemToRilletProduct } from "../item";

const merchandiseItem: Accounting.Item = {
  id: "item-1",
  code: "PART-1",
  name: "Part 1",
  description: "Part 1",
  companyId: "company-1",
  type: "Part",
  unitOfMeasureCode: "EA",
  unitCost: 0,
  unitSalePrice: 1000,
  isPurchased: true,
  isSold: true,
  isTrackedAsInventory: false,
  updatedAt: "2026-09-09T00:00:00.000Z"
};

/**
 * The price scale is the base currency's own `decimalPlaces`. A hardcoded
 * 2-decimal serialization gives a JPY price cents it cannot have and truncates
 * a 3-decimal BHD price.
 */
describe("Rillet merchandise product price precision", () => {
  it("serializes a 0-decimal base currency (JPY) at its own scale", () => {
    const payload = mapItemToRilletProduct({
      item: merchandiseItem,
      accountCodesById: new Map([["acct-sales", "4000"]]),
      revenueAccountId: "acct-sales",
      currency: "JPY",
      decimalPlaces: 0
    });

    expect(payload.price.amount).toEqual({ amount: "1000", currency: "JPY" });
  });
});

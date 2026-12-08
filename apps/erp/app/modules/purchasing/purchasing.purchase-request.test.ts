// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  purchaseOrderLineTypeForItem,
  purchaseQuantityForRequest,
  supplierPartPriceInOrder
} from "./purchasing.models";

describe("purchaseQuantityForRequest", () => {
  const boxOf10 = {
    conversionFactor: 10,
    minimumOrderQuantity: 1,
    orderMultiple: 1
  };

  it("converts the request to the supplier's unit, in whole units", () => {
    expect(purchaseQuantityForRequest(55, boxOf10)).toBe(6);
    expect(purchaseQuantityForRequest(50, boxOf10)).toBe(5);
  });

  it("raises a small request to the minimum order quantity", () => {
    expect(
      purchaseQuantityForRequest(3, { ...boxOf10, minimumOrderQuantity: 2 })
    ).toBe(2);
  });

  it("rounds up to the order multiple", () => {
    expect(
      purchaseQuantityForRequest(31, { ...boxOf10, orderMultiple: 5 })
    ).toBe(5);
    expect(
      purchaseQuantityForRequest(3, {
        conversionFactor: 1,
        minimumOrderQuantity: null,
        orderMultiple: 0.1
      })
    ).toBe(3);
  });

  it("orders the request as asked when the supplier has no part", () => {
    expect(purchaseQuantityForRequest(7.5, null)).toBe(7.5);
  });
});

describe("purchaseOrderLineTypeForItem", () => {
  it("keeps a type a line can carry and makes anything else a Part", () => {
    expect(purchaseOrderLineTypeForItem("Tool")).toBe("Tool");
    expect(purchaseOrderLineTypeForItem("Fixture")).toBe("Part");
    expect(purchaseOrderLineTypeForItem(null)).toBe("Part");
  });
});

describe("supplierPartPriceInOrder", () => {
  const usdOrder = {
    baseCurrencyCode: "USD",
    exchangeRateByCurrency: new Map([["EUR", 0.5]]),
    order: { currencyCode: "USD", exchangeRate: 1 }
  };

  it("converts the part's price from its currency to the order's", () => {
    expect(
      supplierPartPriceInOrder(
        { currencyCode: "EUR", supplierUnitPrice: 10 },
        usdOrder
      )
    ).toBe(20);
  });

  it("is null with no price, or no rate for the part's currency", () => {
    expect(
      supplierPartPriceInOrder(
        { currencyCode: null, supplierUnitPrice: null },
        usdOrder
      )
    ).toBeNull();
    expect(
      supplierPartPriceInOrder(
        { currencyCode: "GBP", supplierUnitPrice: 10 },
        usdOrder
      )
    ).toBeNull();
  });
});

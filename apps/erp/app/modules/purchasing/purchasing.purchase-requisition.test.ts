// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  priceRequisitionLine,
  purchaseOrderLineTypeForItem,
  purchaseQuantityForRequisition,
  purchaseRequisitionOrderRefusal,
  supplierPartPriceInOrder
} from "./purchasing.models";

describe("purchaseQuantityForRequisition", () => {
  const boxOf10 = {
    conversionFactor: 10,
    minimumOrderQuantity: 1,
    orderMultiple: 1
  };

  it("converts the request to the supplier's unit, in whole units", () => {
    expect(purchaseQuantityForRequisition(55, boxOf10)).toBe(6);
    expect(purchaseQuantityForRequisition(50, boxOf10)).toBe(5);
  });

  it("raises a small request to the minimum order quantity", () => {
    expect(
      purchaseQuantityForRequisition(3, { ...boxOf10, minimumOrderQuantity: 2 })
    ).toBe(2);
  });

  it("rounds up to the order multiple", () => {
    expect(
      purchaseQuantityForRequisition(31, { ...boxOf10, orderMultiple: 5 })
    ).toBe(5);
    expect(
      purchaseQuantityForRequisition(3, {
        conversionFactor: 1,
        minimumOrderQuantity: null,
        orderMultiple: 0.1
      })
    ).toBe(3);
  });

  it("orders the request as asked when the supplier has no part", () => {
    expect(purchaseQuantityForRequisition(7.5, null)).toBe(7.5);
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

describe("purchaseRequisitionOrderRefusal", () => {
  const ready = {
    itemReadableId: "BRG-6201",
    supplierId: "sup_1",
    purchasingBlocked: false
  };

  it("orders a requisition with a supplier", () => {
    expect(purchaseRequisitionOrderRefusal(ready)).toBe(null);
  });

  it("asks for a supplier first", () => {
    expect(
      purchaseRequisitionOrderRefusal({ ...ready, supplierId: null })
    ).toBe("Choose a supplier for BRG-6201");
  });

  it("refuses a part with purchasing blocked", () => {
    expect(
      purchaseRequisitionOrderRefusal({ ...ready, purchasingBlocked: true })
    ).toBe("Purchasing is blocked for BRG-6201");
  });
});

describe("priceRequisitionLine", () => {
  const usd = {
    baseCurrencyCode: "USD",
    exchangeRateByCurrency: new Map([["EUR", 0.9]]),
    order: { currencyCode: "USD", exchangeRate: 1 }
  };
  // boxes of 10 at 30 a box, 25 a box from 5 boxes
  const boxOf10 = {
    supplierUnitPrice: 30,
    currencyCode: "USD",
    conversionFactor: 10,
    minimumOrderQuantity: 1,
    orderMultiple: 1,
    priceBreaks: [{ quantity: 5, supplierUnitPrice: 25 }]
  };

  it("prices the line at the break its quantity reaches", () => {
    // 55 each is 6 boxes, past the 5-box break
    expect(
      priceRequisitionLine(
        { quantity: 55, itemUnitCost: 2, supplierPart: boxOf10 },
        usd
      )
    ).toEqual({
      purchaseQuantity: 6,
      conversionFactor: 10,
      supplierUnitPrice: 25
    });
  });

  it("converts a part priced in another currency to the order's", () => {
    // 18 EUR at 0.9 EUR to the dollar is 20 USD
    expect(
      priceRequisitionLine(
        {
          quantity: 4,
          itemUnitCost: null,
          supplierPart: {
            ...boxOf10,
            currencyCode: "EUR",
            supplierUnitPrice: 18,
            conversionFactor: 1,
            priceBreaks: []
          }
        },
        usd
      )
    ).toEqual({
      purchaseQuantity: 4,
      conversionFactor: 1,
      supplierUnitPrice: 20
    });
  });

  it("prices from the item's cost, per supplier unit, when the part has no price", () => {
    // a box of 10 at 4 each is 40 USD, and 36 EUR on a euro order
    const unpriced = { ...boxOf10, supplierUnitPrice: null, priceBreaks: [] };
    expect(
      priceRequisitionLine(
        { quantity: 10, itemUnitCost: 4, supplierPart: unpriced },
        { ...usd, order: { currencyCode: "EUR", exchangeRate: 0.9 } }
      )
    ).toEqual({
      purchaseQuantity: 1,
      conversionFactor: 10,
      supplierUnitPrice: 36
    });
  });
});

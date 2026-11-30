// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createElement } from "react";
import { describe, expect, it } from "vitest";
import { printed } from "./printed-test-fixture";
import QuotePDF from "./QuotePDF";

const line = {
  id: "line-1",
  quoteId: "quote-1",
  itemId: "item-1",
  itemReadableId: "SAT-1000",
  description: "Satellite bus",
  status: "Complete",
  quantity: [1],
  taxPercent: 0,
  thumbnailPath: "_templates/aerospace_satellite/SAT-1000.svg"
};

const price = (
  quoteLineId: string,
  leadTime: number,
  convertedNetExtendedPrice: number
) => ({
  quoteLineId,
  quantity: 1,
  leadTime,
  convertedUnitPrice: convertedNetExtendedPrice,
  convertedNetExtendedPrice,
  convertedShippingCost: 0
});

const quote = async (over: Record<string, unknown>) =>
  (
    await printed(
      createElement(QuotePDF, {
        company: { name: "Acme", baseCurrencyCode: "USD" },
        printDate: "2026-06-01",
        locale: "en-US",
        exchangeRate: 1,
        quote: { id: "quote-1", quoteId: "Q000001", currencyCode: "USD" },
        quoteLines: [line],
        quoteLinePrices: [],
        quoteCustomerDetails: {},
        paymentTerms: [],
        shippingMethods: [],
        terms: {},
        thumbnails: {},
        ...over
      } as never)
    )
  ).lines;

describe("QuotePDF", () => {
  // The route records a line whose thumbnail could not be downloaded as
  // `null`; an <Image> with a null src crashes react-pdf's layout with
  // "Cannot read properties of undefined (reading 'width')".
  it("prints a line whose thumbnail failed to load", async () => {
    const lines = await quote({ thumbnails: { "line-1": null } });
    expect(lines.join(" ")).toContain("SAT-1000");
  }, 30000);

  it("leaves a No Quote line, its price and its lead time off the document", async () => {
    const lines = await quote({
      quoteLines: [
        line,
        {
          ...line,
          id: "line-2",
          itemReadableId: "SAT-2000",
          status: "No Quote",
          noQuoteReason: "nqr_1"
        }
      ],
      quoteLinePrices: [price("line-1", 5, 100), price("line-2", 30, 900)]
    });
    expect(lines).toEqual(
      expect.arrayContaining([
        "Max Lead Time: 5 days",
        "1 EA 100.00 5 days 100.00",
        "Subtotal (USD) 100.00",
        "Total (USD) 100.00"
      ])
    );
    expect(lines.join(" ")).not.toContain("SAT-2000");
  }, 30000);
});

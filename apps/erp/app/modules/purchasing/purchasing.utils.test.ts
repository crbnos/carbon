// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  priceOutsideProcessingLines,
  supplierQuoteForSupplier
} from "./purchasing.utils";

// Rows as the share page's loader reads them: whole rows, internal columns included.
const internal = { type: "doc", content: [{ type: "text", text: "margin" }] };
const quote = {
  id: "sq_1",
  supplierQuoteId: "SQ000001",
  status: "Draft" as const,
  expirationDate: "2027-04-07",
  currencyCode: "EUR",
  exchangeRate: 1.08,
  internalNotes: internal,
  externalNotes: null,
  createdBy: "user_1",
  companyId: "co_1"
};
const company = {
  name: "Acme Fabrication",
  logoLight: "https://cdn/light.png",
  logoDark: null,
  taxId: "TAX-1",
  addressLine1: "1 Main St",
  ownerId: "user_1"
};
const line = {
  id: "line_1",
  itemId: "item_1",
  itemReadableId: "BRKT-100",
  description: "Bracket",
  supplierQuoteLineType: "Part",
  quantity: [10, 50],
  purchaseUnitOfMeasureCode: "BOX",
  inventoryUnitOfMeasureCode: "EA",
  externalNotes: { type: "doc" },
  internalNotes: internal,
  unitCost: 4.2,
  accountName: "Cost of Goods Sold",
  thumbnailPath: "co_1/thumbnails/item_1.png"
};
const price = {
  supplierQuoteLineId: "line_1",
  quantity: 10,
  supplierUnitPrice: 5,
  leadTime: 7,
  supplierShippingCost: 2,
  supplierTaxAmount: 1,
  unitPrice: 4.63,
  shippingCost: 1.85,
  exchangeRate: 1.08,
  createdBy: "user_1"
};

describe("supplierQuoteForSupplier", () => {
  it("sends only what the supplier sees, never internal notes, costs or rates", () => {
    expect(
      supplierQuoteForSupplier({
        quote,
        company,
        lines: [line],
        prices: [price]
      })
    ).toEqual({
      quote: {
        supplierQuoteId: "SQ000001",
        status: "Draft",
        expirationDate: "2027-04-07",
        currencyCode: "EUR"
      },
      company: {
        name: "Acme Fabrication",
        logoLight: "https://cdn/light.png",
        logoDark: null
      },
      quoteLines: [
        {
          id: "line_1",
          itemReadableId: "BRKT-100",
          description: "Bracket",
          supplierQuoteLineType: "Part",
          quantity: [10, 50],
          purchaseUnitOfMeasureCode: "BOX",
          inventoryUnitOfMeasureCode: "EA",
          externalNotes: { type: "doc" }
        }
      ],
      quoteLinePrices: [
        {
          supplierQuoteLineId: "line_1",
          quantity: 10,
          supplierUnitPrice: 5,
          leadTime: 7,
          supplierShippingCost: 2,
          supplierTaxAmount: 1
        }
      ]
    });
  });

  it("sends no company when the company could not be read", () => {
    expect(
      supplierQuoteForSupplier({ quote, company: null, lines: [], prices: [] })
        .company
    ).toBeNull();
  });
});

// A supplier charges its minimum once for a batch of one process. Worked
// example: 5.00 a part with a 150.00 minimum. Jobs of 10, 5 and 5 parts make
// a 100.00 batch, so the supplier charges 150.00: 7.50 a part.
describe("priceOutsideProcessingLines", () => {
  const line = (quantity: number, unitCost = 5, minimumCost = 150) => ({
    quantity,
    unitCost,
    minimumCost
  });
  const prices = (result: ReturnType<typeof priceOutsideProcessingLines>) =>
    result.lines.map((l) => l.supplierUnitPrice);

  it("charges the unit cost when the batch is above the minimum", () => {
    expect(
      priceOutsideProcessingLines([line(20), line(10), line(10)], 1)
    ).toEqual({
      baseTotal: 200,
      minimum: 150,
      total: 200,
      lines: [
        { supplierUnitPrice: 5 },
        { supplierUnitPrice: 5 },
        { supplierUnitPrice: 5 }
      ]
    });
  });

  it("charges the minimum once and spreads it when the batch is below it", () => {
    expect(
      priceOutsideProcessingLines([line(10), line(5), line(5)], 1)
    ).toEqual({
      baseTotal: 100,
      minimum: 150,
      total: 150,
      lines: [
        { supplierUnitPrice: 7.5 },
        { supplierUnitPrice: 7.5 },
        { supplierUnitPrice: 7.5 }
      ]
    });
  });

  it("charges a line sent alone its own minimum", () => {
    expect(prices(priceOutsideProcessingLines([line(10)], 1))).toEqual([15]);
  });

  it("charges the largest minimum of the group", () => {
    expect(
      priceOutsideProcessingLines([line(2, 5, 100), line(2, 5, 150)], 1).total
    ).toBe(150);
  });

  it("spreads the minimum in proportion to each line's base amount", () => {
    // 50.00 + 50.00 below 150.00: each line carries 75.00.
    expect(
      prices(priceOutsideProcessingLines([line(10, 5), line(5, 10)], 1))
    ).toEqual([7.5, 15]);
  });

  it("spreads the minimum by quantity when every base amount is 0", () => {
    // 90.00 over 3 parts: 30.00 a part.
    expect(
      prices(priceOutsideProcessingLines([line(1, 0, 90), line(2, 0, 90)], 1))
    ).toEqual([30, 30]);
  });

  it("spreads the minimum in equal parts when every quantity is 0", () => {
    expect(
      prices(priceOutsideProcessingLines([line(0, 0, 90), line(0, 0, 90)], 1))
    ).toEqual([45, 45]);
  });

  it("rounds each unit price to the internal scale", () => {
    // 100.00 over 9 parts.
    expect(
      prices(
        priceOutsideProcessingLines(
          [line(3, 0, 100), line(3, 0, 100), line(3, 0, 100)],
          1
        )
      )
    ).toEqual([11.11111, 11.11111, 11.11111]);
  });

  it("converts to the supplier's currency with the order's rate", () => {
    // 5.00 in the company currency at 0.9 supplier units for each one.
    expect(priceOutsideProcessingLines([line(10, 5, 0)], 0.9)).toEqual({
      baseTotal: 45,
      minimum: 0,
      total: 45,
      lines: [{ supplierUnitPrice: 4.5 }]
    });
  });

  it.each([0, -1, Number.NaN])("reads an exchange rate of %s as 1", (rate) => {
    expect(prices(priceOutsideProcessingLines([line(10, 5, 0)], rate))).toEqual(
      [5]
    );
  });

  it("charges the unit cost on a line with no quantity and no minimum", () => {
    expect(
      prices(
        priceOutsideProcessingLines(
          [{ quantity: Number.NaN, unitCost: 5, minimumCost: 0 }],
          1
        )
      )
    ).toEqual([5]);
  });

  it("reads a negative unit cost as 0", () => {
    expect(
      prices(
        priceOutsideProcessingLines(
          [{ quantity: 10, unitCost: -5, minimumCost: 0 }],
          1
        )
      )
    ).toEqual([0]);
  });

  it("prices no lines as an empty group", () => {
    expect(priceOutsideProcessingLines([], 1)).toEqual({
      baseTotal: 0,
      minimum: 0,
      total: 0,
      lines: []
    });
  });
});

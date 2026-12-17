// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import type { Xero } from "../../models";
import { toXeroTaxRateOptions } from "../../provider";
import { resolveXeroTaxType } from "../../tax";
import { type XeroSalesOrderLine, xeroSalesOrderLineTax } from "../sales-order";

/**
 * A sales order goes to Xero as a Quote. Each line carries Carbon's tax: the
 * line's rate on the amount the line is sent with, at the mapped sales
 * `TaxType` (a legacy line matches its percentage; an untaxed one is NONE).
 * A quote with no taxed line at all goes out as it did before tax codes: no
 * `TaxType` and no `TaxAmount`, so Xero applies the account's default rate.
 */

const XERO_TAX_RATES: Xero.TaxRate[] = [
  {
    TaxType: "OUTPUT2",
    Name: "20% (VAT on Income)",
    EffectiveRate: 20,
    CanApplyToRevenue: true,
    CanApplyToExpenses: false
  },
  {
    TaxType: "RROUTPUT",
    Name: "5% (VAT on Income)",
    EffectiveRate: 5,
    CanApplyToRevenue: true,
    CanApplyToExpenses: false
  },
  { TaxType: "NONE", Name: "No VAT", EffectiveRate: 0 }
];

const line = (overrides: Partial<XeroSalesOrderLine>): XeroSalesOrderLine => ({
  id: "sol-1",
  salesOrderLineType: "Part",
  itemId: null,
  itemCode: null,
  description: "Bracket",
  quantity: 2,
  unitPrice: 50,
  setupPrice: 0,
  accountNumber: "4000",
  lineAmount: 100,
  taxPercent: 0,
  taxCodeId: null,
  ...overrides
});

/** A quote line's TaxType and TaxAmount, as SalesOrderSyncer.mapToRemote
 *  resolves them once a line needs a mapped rate. */
const quoteLineTax = (quoteLine: XeroSalesOrderLine) => {
  const taxAmount = xeroSalesOrderLineTax(quoteLine, 2);
  return [
    resolveXeroTaxType({
      context: {
        catalogLoaded: true,
        mappings: new Map(),
        options: toXeroTaxRateOptions(XERO_TAX_RATES),
        reverseChargeCodeIds: new Set(),
        noTaxCodeFallback: new Set(),
        accountClassByCode: new Map()
      },
      documentId: "so-1",
      direction: "sales",
      taxCodeId: quoteLine.taxCodeId,
      taxPercent: quoteLine.taxPercent,
      netAmount: quoteLine.lineAmount,
      taxAmount,
      decimalPlaces: 2,
      accountCode: null
    }),
    taxAmount
  ];
};

it("matches a legacy 5% line by its percentage, and sends NONE untaxed", () => {
  expect(quoteLineTax(line({ taxPercent: 0.05 }))).toEqual(["RROUTPUT", 5]);
  expect(quoteLineTax(line({}))).toEqual(["NONE", 0]);
});

describe("xeroSalesOrderLineTax", () => {
  it("refuses a taxed line whose currency has no decimals", () => {
    expect(() =>
      xeroSalesOrderLineTax(
        { id: "sol-1", lineAmount: 100, taxPercent: 0.2 },
        null
      )
    ).toThrow(/decimal places/);
  });
});

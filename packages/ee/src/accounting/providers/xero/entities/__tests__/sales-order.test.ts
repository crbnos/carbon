// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { afterEach, describe, expect, it, vi } from "vitest";
import type { Xero } from "../../models";
import {
  SalesOrderSyncer,
  type XeroSalesOrder,
  type XeroSalesOrderLine,
  xeroSalesOrderLineTax
} from "../sales-order";
import { xeroPush } from "./xero-push-test-fixture";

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

const quotePush = (options: Parameters<typeof xeroPush>[2] = {}) =>
  xeroPush<XeroSalesOrder, Xero.Quote>(SalesOrderSyncer, "salesOrder", {
    linked: { "customer:cust-1": "contact-1" },
    taxRates: XERO_TAX_RATES,
    ...options
  });

afterEach(() => vi.unstubAllGlobals());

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

const salesOrder = (lines: XeroSalesOrderLine[]): XeroSalesOrder => ({
  id: "so-1",
  salesOrderId: "SO000001",
  companyId: "company-1",
  customerId: "cust-1",
  customerExternalId: null,
  status: "Confirmed",
  orderDate: "2026-10-01",
  currencyCode: "GBP",
  exchangeRate: 1,
  customerReference: null,
  currencyDecimalPlaces: 2,
  lines,
  updatedAt: "2026-10-01T00:00:00.000Z"
});

describe("Xero SalesOrderSyncer.mapToRemote (TaxType and TaxAmount)", () => {
  it("matches a legacy 5% line by its percentage, and sends NONE untaxed", async () => {
    const payload = await quotePush().map(
      salesOrder([
        line({ id: "sol-1", taxPercent: 0.05 }),
        line({ id: "sol-2" }),
        line({ id: "sol-3", salesOrderLineType: "Comment" })
      ])
    );
    expect(
      payload.LineItems?.map((item) => [item.TaxType, item.TaxAmount])
    ).toEqual([
      ["RROUTPUT", 5],
      ["NONE", 0]
    ]);
  });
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

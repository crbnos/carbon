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
import { taxMapping, warning, xeroPush } from "./xero-push-test-fixture";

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

const UK20 = taxMapping("tc_uk20:sales", "OUTPUT2", 0.2);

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
  it("sends the code's mapped sales TaxType with the line's tax", async () => {
    const payload = await quotePush({ taxMappings: [UK20] }).map(
      salesOrder([line({ taxCodeId: "tc_uk20", taxPercent: 0.2 })])
    );
    expect(payload.LineItems?.[0]).toMatchObject({
      LineAmount: 100,
      TaxType: "OUTPUT2",
      TaxAmount: 20
    });
  });

  it("sends neither TaxType nor TaxAmount when no line is taxed", async () => {
    const push = quotePush();
    const payload = await push.map(
      salesOrder([
        line({ id: "sol-1" }),
        line({ id: "sol-2", lineAmount: 40 }),
        line({ id: "sol-3", salesOrderLineType: "Comment" })
      ])
    );
    expect(payload.Contact).toEqual({ ContactID: "contact-1" });
    expect(payload.LineAmountTypes).toBe("Exclusive");
    expect(payload.LineItems).toHaveLength(2);
    for (const item of payload.LineItems ?? []) {
      expect(item).not.toHaveProperty("TaxType");
      expect(item).not.toHaveProperty("TaxAmount");
    }
    // A company with no tax codes never waits on GET /TaxRates.
    expect(push.requests).toEqual([]);
  });

  it("states NONE on an untaxed line beside a coded one", async () => {
    const payload = await quotePush({ taxMappings: [UK20] }).map(
      salesOrder([
        line({ id: "sol-1", taxCodeId: "tc_uk20", taxPercent: 0.2 }),
        line({ id: "sol-2" })
      ])
    );
    expect(
      payload.LineItems?.map((item) => [item.TaxType, item.TaxAmount])
    ).toEqual([
      ["OUTPUT2", 20],
      ["NONE", 0]
    ]);
  });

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

  it("stops an unmapped code with the Warning before the customer is provisioned", async () => {
    const push = quotePush({ linked: {} });
    await expect(
      push.map(salesOrder([line({ taxCodeId: "tc_uk20", taxPercent: 0.2 })]))
    ).rejects.toMatchObject(warning("UNMAPPED_TAX_CODES"));
    expect(push.requests.filter(({ method }) => method !== "GET")).toEqual([]);
  });
});

describe("xeroSalesOrderLineTax", () => {
  it("rounds the line's tax at the currency's decimals", () => {
    expect(
      xeroSalesOrderLineTax(
        { id: "sol-1", lineAmount: 33.33, taxPercent: 0.2 },
        2
      )
    ).toBe(6.67);
  });

  it("refuses a taxed line whose currency has no decimals", () => {
    expect(() =>
      xeroSalesOrderLineTax(
        { id: "sol-1", lineAmount: 100, taxPercent: 0.2 },
        null
      )
    ).toThrow(/decimal places/);
  });
});

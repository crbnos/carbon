// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { afterEach, describe, expect, it, vi } from "vitest";
import type { Accounting } from "../../../../core/types";
import type { Xero } from "../../models";
import { SalesInvoiceSyncer } from "../invoice";
import { taxMapping, warning, xeroPush } from "./xero-push-test-fixture";

/**
 * Item-referenced AR invoices post to the item's mapped REVENUE account
 * (accountDefault.salesAccount → account-mapping externalCode) — the same
 * resolution that feeds Rillet's product account_code and QBO's
 * IncomeAccountRef. There is no blunt default-account-code fallback: when
 * the company default is unset or unmapped, mapToRemote throws the
 * structured UNMAPPED_ACCOUNTS Warning instead. COGS stays on the shipment
 * journal.
 */

const invoice = (): Accounting.SalesInvoice =>
  ({
    id: "si_1",
    invoiceId: "INV000001",
    companyId: "company-1",
    customerId: "cust-1",
    customerExternalId: null,
    status: "Pending",
    currencyCode: "USD",
    baseCurrencyCode: "USD",
    baseCurrencyDecimalPlaces: 2,
    currencyDecimalPlaces: 2,
    headerShippingCost: 0,
    shippingRevenueAccountId: "acct_shipping",
    salesRevenueAccountId: "acct_sales",
    exchangeRate: 1,
    dateIssued: "2026-08-04",
    dateDue: null,
    datePaid: null,
    customerReference: null,
    subtotal: 100,
    totalTax: 0,
    totalDiscount: 0,
    totalAmount: 100,
    balance: 100,
    lines: [
      {
        id: "sil-1",
        invoiceLineType: "Part",
        itemId: "item-1",
        itemCode: "WIDGET-1",
        description: "Widget",
        quantity: 2,
        unitPrice: 50,
        shippingCost: 0,
        addOnCost: 0,
        nonTaxableAddOnCost: 0,
        taxPercent: 0,
        lineAmount: 100
      }
    ],
    updatedAt: "2026-08-04T00:00:00.000Z"
  }) as unknown as Accounting.SalesInvoice;

/** The organisation's tax rates, as GET /TaxRates returns them. */
const XERO_TAX_RATES: Xero.TaxRate[] = [
  {
    TaxType: "OUTPUT",
    Name: "Sales Tax",
    EffectiveRate: 10,
    CanApplyToRevenue: true,
    CanApplyToExpenses: false
  },
  {
    TaxType: "OUTPUT2",
    Name: "20% (VAT on Income)",
    EffectiveRate: 20,
    CanApplyToRevenue: true,
    CanApplyToExpenses: false
  },
  {
    TaxType: "INPUT2",
    Name: "20% (VAT on Expenses)",
    EffectiveRate: 20,
    CanApplyToRevenue: false,
    CanApplyToExpenses: true
  },
  { TaxType: "NONE", Name: "No VAT", EffectiveRate: 0 }
];

const ACCOUNTS = { acct_sales: "4000", acct_shipping: "4010" };

const invoicePush = (options: Parameters<typeof xeroPush>[2] = {}) =>
  xeroPush<Accounting.SalesInvoice, Xero.Invoice>(
    SalesInvoiceSyncer,
    "invoice",
    {
      accounts: ACCOUNTS,
      linked: { "customer:cust-1": "customer-remote" },
      taxRates: XERO_TAX_RATES,
      ...options
    }
  );

afterEach(() => vi.unstubAllGlobals());

describe("SalesInvoiceSyncer.mapToRemote (item revenue account)", () => {
  it("posts to the mapped sales account, for the linked customer", async () => {
    const payload = await invoicePush().map(invoice());

    expect(payload.Contact).toEqual({ ContactID: "customer-remote" });
    expect(payload.LineItems[0]?.AccountCode).toBe("4000");
    // NO ItemCode: Xero lines are already account-coded, so the item was pure
    // subledger detail and carrying it mirrored Carbon's parts catalog into
    // Xero Items. The item name stays in Description.
    expect(payload.LineItems[0]?.ItemCode).toBeUndefined();
    expect(payload.LineItems[0]?.Description).toContain("Widget");
    expect(payload.LineItems[0]?.TaxType).toBe("NONE");
    expect(payload.LineAmountTypes).toBe("Exclusive");
  });

  // Nothing is linked: a refusal that came after the customer push would fail
  // on that push instead.
  it.each<[string, Partial<Accounting.SalesInvoice>, Record<string, string>]>([
    ["no posted sales account", { salesRevenueAccountId: null }, ACCOUNTS],
    ["a sales account Xero has no code for", {}, {}],
    [
      "a fixed-asset disposal beside a part",
      {
        subtotal: 200,
        totalAmount: 200,
        balance: 200,
        lines: [
          invoice().lines[0]!,
          {
            ...invoice().lines[0]!,
            id: "sil-asset",
            invoiceLineType: "Fixed Asset"
          }
        ]
      },
      ACCOUNTS
    ]
  ])("refuses %s before the customer push", async (_, source, accounts) => {
    const push = invoicePush({ accounts, linked: {} });
    await expect(push.map({ ...invoice(), ...source })).rejects.toMatchObject(
      warning("UNMAPPED_ACCOUNTS")
    );
    expect(push.requests).toEqual([]);
  });
});

/**
 * Foreign-currency AR. `salesInvoiceLine.unitPrice` is stored in the company
 * BASE currency (`convertedUnitPrice` is the document mirror), so a payload
 * declaring `CurrencyCode: "EUR"` must carry EUR amounts, not the base ones.
 *
 * Xero's `CurrencyRate` runs the SAME direction as Carbon's
 * `currency.exchangeRate`: foreign per base. Xero's multicurrency guide is
 * explicit — "The units of CurrencyRate are always [Foreign Currency] PER
 * [Base Currency] ... A CurrencyRate of 1.10 for a EUR invoice against a
 * GBP-base-currency organisation says that 1 GBP = 1.1 EUR." So the rate is
 * passed through unchanged; inverting it triggers Xero's "inverse rate"
 * warning and books base amounts wrong.
 */
const fxInvoice = (): Accounting.SalesInvoice =>
  ({
    ...invoice(),
    currencyCode: "EUR",
    // 0.80 EUR per 1 USD of base -- Xero's units exactly
    exchangeRate: 0.8,
    subtotal: 100,
    totalAmount: 100,
    balance: 100,
    lines: [
      {
        id: "sil-1",
        invoiceLineType: "Part",
        itemId: "item-1",
        itemCode: "WIDGET-1",
        description: "Widget",
        quantity: 2,
        // base currency: 2 x 50 = 100 base, i.e. 80 EUR
        unitPrice: 50,
        convertedUnitPrice: 40,
        shippingCost: 0,
        addOnCost: 0,
        nonTaxableAddOnCost: 0,
        taxPercent: 0,
        lineAmount: 100
      }
    ]
  }) as unknown as Accounting.SalesInvoice;

describe("SalesInvoiceSyncer.mapToRemote (foreign currency)", () => {
  it("pushes line amounts in the currency the payload declares", async () => {
    const payload = await invoicePush().map(fxInvoice());
    expect(payload.CurrencyCode).toBe("EUR");
    // One monetary unit carries the full 80 EUR net; source detail remains.
    expect(payload.LineItems[0]?.UnitAmount).toBe(80);
    expect(payload.LineItems[0]?.Description).toContain("2 × 40 EUR");
    expect(payload.LineItems[0]?.LineAmount).toBe(80);
  });

  it("pushes a discounted line's NET amount", async () => {
    const source = fxInvoice();
    // 2 × 50 base list, 20% off → 80 base merchandise, 64 EUR at 0.8.
    const payload = await invoicePush().map({
      ...source,
      subtotal: 80,
      totalAmount: 80,
      balance: 80,
      lines: [{ ...source.lines[0]!, discountPercent: 0.2, lineAmount: 80 }]
    });
    expect(payload.LineItems[0]?.UnitAmount).toBe(64);
    expect(payload.LineItems[0]?.LineAmount).toBe(64);
    expect(payload.LineItems[0]?.Description).toContain("2 × 32 EUR");
    expect(payload.LineItems[0]).not.toHaveProperty("DiscountRate");
  });

  it("passes CurrencyRate through unchanged (foreign per base, both sides)", async () => {
    const payload = await invoicePush().map(fxInvoice());
    // Xero wants EUR per USD, which is what Carbon already stores. Sending the
    // reciprocal (1.25) is the documented "inverse rate" mistake.
    expect(payload.CurrencyRate).toBeCloseTo(0.8, 6);
  });

  // Xero creates an invoice only as DRAFT, SUBMITTED or AUTHORISED; it marks
  // one PAID itself once the payment push applies the payments.
  it.each(["Paid", "Partially Paid"] as const)(
    "sends a %s invoice as AUTHORISED",
    async (status) => {
      const payload = await invoicePush().map({ ...invoice(), status });
      expect(payload.Status).toBe("AUTHORISED");
    }
  );

  it("omits CurrencyRate on a base-currency invoice rather than sending 1", async () => {
    const payload = await invoicePush().map(invoice());
    // Xero: "Setting a CurrencyRate of 1 is redundant and considered incorrect."
    expect(payload.CurrencyRate).toBeUndefined();
  });
});

function chargedInvoice(): Accounting.SalesInvoice {
  const source = invoice();
  return {
    ...source,
    currencyCode: "EUR",
    exchangeRate: 0.8,
    headerShippingCost: 5,
    shippingRevenueAccountId: "acct_shipping",
    salesRevenueAccountId: "acct_sales",
    subtotal: 133,
    totalTax: 13,
    totalAmount: 151,
    balance: 151,
    lines: [
      {
        ...source.lines[0]!,
        quantity: 1,
        unitPrice: 100,
        convertedUnitPrice: 80,
        shippingCost: 10,
        addOnCost: 20,
        nonTaxableAddOnCost: 3,
        taxPercent: 0.1
      }
    ]
  };
}
describe("Xero native sales components", () => {
  it("maps sales/shipping separately and sends fractional native tax exactly once in document currency", async () => {
    const payload = await invoicePush().map(chargedInvoice());
    expect(payload).toMatchObject({
      SubTotal: 110.4,
      TotalTax: 10.4,
      Total: 120.8,
      AmountDue: 120.8,
      CurrencyCode: "EUR",
      CurrencyRate: 0.8,
      LineAmountTypes: "Exclusive"
    });
    expect(
      payload.LineItems.map((line) => [
        line.AccountCode,
        line.LineAmount,
        line.TaxAmount,
        line.TaxType
      ])
    ).toEqual([
      // A legacy 10% line (no code) takes the one 10% revenue rate.
      ["4000", 80, 8, "OUTPUT"],
      ["4000", 16, 1.6, "OUTPUT"],
      ["4000", 2.4, 0, "NONE"],
      ["4010", 8, 0.8, "OUTPUT"],
      ["4010", 4, 0, "NONE"]
    ]);
  });
  it.each<[string, Partial<Accounting.SalesInvoice>, Record<string, string>]>([
    ["a shipping account Xero has no code for", {}, { acct_sales: "4000" }],
    ["no posted shipping account", { shippingRevenueAccountId: null }, ACCOUNTS]
  ])("refuses %s before the customer push", async (_, source, accounts) => {
    const push = invoicePush({ accounts, linked: {} });
    await expect(
      push.map({ ...chargedInvoice(), ...source })
    ).rejects.toMatchObject(warning("UNMAPPED_ACCOUNTS"));
    expect(push.requests).toEqual([]);
  });
});

describe("Xero service job revenue", () => {
  const accounts = { ...ACCOUNTS, acct_service: "4300" };

  it("codes a service job's lines to Service Revenue and a part line to Sales", async () => {
    const source = invoice();
    source.serviceRevenueAccountId = "acct_service";
    source.subtotal = 385;
    source.totalAmount = 385;
    source.balance = 385;
    source.lines.push({
      ...source.lines[0]!,
      id: "sil-labor",
      invoiceLineType: "Service",
      itemId: null,
      itemCode: null,
      description: "Labor",
      quantity: 3,
      unitPrice: 95,
      lineAmount: 285,
      serviceJobId: "sj-1"
    });
    const payload = await invoicePush({ accounts }).map(source);
    expect(
      payload.LineItems.map((line) => [line.AccountCode, line.LineAmount])
    ).toEqual([
      ["4000", 100],
      ["4300", 285]
    ]);
  });

  it("needs no sales account for a service-only invoice", async () => {
    const source = invoice();
    source.salesRevenueAccountId = null;
    source.serviceRevenueAccountId = "acct_service";
    source.lines[0] = { ...source.lines[0]!, serviceJobId: "sj-1" };
    const payload = await invoicePush({ accounts }).map(source);
    expect(payload.LineItems.map((line) => line.AccountCode)).toEqual(["4300"]);
  });

  it("refuses an unmapped Service Revenue account before the customer push", async () => {
    const source = invoice();
    source.serviceRevenueAccountId = "acct_service";
    source.lines[0] = { ...source.lines[0]!, serviceJobId: "sj-1" };
    const push = invoicePush({ linked: {} });
    await expect(push.map(source)).rejects.toMatchObject(
      warning("UNMAPPED_ACCOUNTS", {
        message: expect.stringContaining("Service Revenue")
      })
    );
    expect(push.requests).toEqual([]);
  });
});

describe("Xero posted facts and monetary representation", () => {
  it("keeps the posted shipping account after changing defaults", async () => {
    const source = chargedInvoice();
    const payload = await invoicePush({
      accounts: { ...ACCOUNTS, acct_replacement: "4050" },
      rows: {
        accountDefault: [
          {
            companyId: "company-1",
            salesShippingRevenueAccount: "acct_replacement"
          }
        ]
      }
    }).map(source);
    expect(
      payload.LineItems.filter((line) =>
        line.Description?.startsWith("Shipping")
      ).map((line) => line.AccountCode)
    ).toEqual(["4010", "4010"]);
  });
  it("represents bulk native tax against a monetary unit without losing the source quantity", async () => {
    const source = invoice();
    source.totalTax = 10;
    source.totalAmount = 110;
    source.balance = 110;
    source.lines[0] = {
      ...source.lines[0]!,
      quantity: 100,
      unitPrice: 1,
      taxPercent: 0.1
    };
    const payload = await invoicePush().map(source);
    expect(payload.LineItems[0]).toMatchObject({
      Quantity: 1,
      UnitAmount: 100,
      LineAmount: 100,
      TaxAmount: 10
    });
    expect(payload.LineItems[0]?.Description).toContain("100 × 1 USD");
  });
  it("refuses subcent document principal before dependency writes", async () => {
    const source = invoice();
    source.currencyDecimalPlaces = 3;
    source.subtotal = 1.001;
    source.totalAmount = 1.001;
    source.balance = 1.001;
    source.lines[0] = { ...source.lines[0]!, quantity: 1, unitPrice: 1.001 };
    await expect(invoicePush().map(source)).rejects.toThrow(
      /Xero.*precision|Xero.*decimal/i
    );
  });
  it("pins an explicit foreign 1:1 rate", async () => {
    const source = invoice();
    source.currencyCode = "EUR";
    expect((await invoicePush().map(source)).CurrencyRate).toBe(1);
  });
  // The batch request's precision is XeroProvider.upsertInvoiceDocuments' (provider.test.ts).
  it("opts into supported unit precision at the actual invoice transport", async () => {
    const { syncer, map, requests } = invoicePush({
      request: () => ({ Invoices: [{ InvoiceID: "remote" }] })
    });
    const payload = await map(invoice());
    await syncer.upsertRemote(payload, "si_1");
    expect(
      requests.filter(({ method }) => method === "POST").map(({ path }) => path)
    ).toEqual(["/Invoices?unitdp=4"]);
  });
});

it("preserves an exact extended net when the source unit price has four decimals", async () => {
  const source = fxInvoice();
  source.subtotal = 59.997;
  source.totalAmount = 59.997;
  source.balance = 59.997;
  source.lines[0] = {
    ...source.lines[0]!,
    quantity: 3,
    unitPrice: 19.999,
    convertedUnitPrice: 15.9992
  };
  const payload = await invoicePush().map(source);
  expect(payload.LineItems[0]).toMatchObject({
    Quantity: 1,
    UnitAmount: 48,
    LineAmount: 48
  });
  expect(payload.LineItems[0]?.Description).toContain("3 × 15.9992 EUR");
  expect(payload.Total).toBe(48);
});
it("preserves a negative untaxed offset without increasing the invoice principal", async () => {
  const source = invoice();
  source.subtotal = 90;
  source.totalAmount = 90;
  source.balance = 90;
  source.lines.push({
    ...source.lines[0]!,
    id: "offset",
    quantity: 5,
    unitPrice: -2
  });
  const payload = await invoicePush().map(source);
  expect(
    payload.LineItems.map((line) => [
      line.Quantity,
      line.UnitAmount,
      line.LineAmount,
      line.TaxAmount
    ])
  ).toEqual([
    [1, 100, 100, 0],
    [1, -10, -10, 0]
  ]);
  expect(payload.Total).toBe(90);
});
describe("Xero sales invoice tax rates (mapped TaxType)", () => {
  /** A £100 line at "UK Standard 20%", plus a non-taxable add-on. */
  const codedInvoice = (taxCodeId: string | null): Accounting.SalesInvoice => {
    const source = invoice();
    return {
      ...source,
      currencyCode: "GBP",
      baseCurrencyCode: "GBP",
      subtotal: 105,
      totalTax: 20,
      totalAmount: 125,
      balance: 125,
      lines: [
        {
          ...source.lines[0]!,
          quantity: 1,
          unitPrice: 100,
          nonTaxableAddOnCost: 5,
          taxPercent: 0.2,
          taxCodeId
        }
      ]
    };
  };
  const UK20 = taxMapping("tc_uk20:sales", "OUTPUT2", 0.2);
  const UK20_PURCHASE = taxMapping("tc_uk20:purchase", "INPUT2", 0.2);
  const taxPush = (options: Parameters<typeof invoicePush>[0]) =>
    invoicePush({ rows: { taxCode: [] }, ...options });

  it("sends the code's mapped sales TaxType, and NONE on the non-taxable add-on", async () => {
    const payload = await taxPush({
      taxMappings: [UK20, UK20_PURCHASE]
    }).map(codedInvoice("tc_uk20"));
    expect(
      payload.LineItems.map((line) => [
        line.LineAmount,
        line.TaxAmount,
        line.TaxType
      ])
    ).toEqual([
      [100, 20, "OUTPUT2"],
      [5, 0, "NONE"]
    ]);
  });

  it("stops a code mapped only for purchases before the customer is provisioned", async () => {
    const push = taxPush({ taxMappings: [UK20_PURCHASE], linked: {} });
    await expect(push.map(codedInvoice("tc_uk20"))).rejects.toMatchObject(
      warning("UNMAPPED_TAX_CODES", {
        metadata: expect.objectContaining({
          taxCodeId: "tc_uk20",
          direction: "sales"
        })
      })
    );
    expect(push.requests.filter(({ method }) => method !== "GET")).toEqual([]);
  });

  it("matches a legacy 20% line to the one 20% revenue rate", async () => {
    const payload = await taxPush({}).map(codedInvoice(null));
    expect(payload.LineItems[0]?.TaxType).toBe("OUTPUT2");
  });

  it("refuses a legacy percent that matches two revenue rates", async () => {
    const push = taxPush({
      taxRates: [
        ...XERO_TAX_RATES,
        {
          TaxType: "TAX002",
          Name: "Reduced 20%",
          EffectiveRate: 20,
          CanApplyToRevenue: true
        }
      ]
    });
    await expect(push.map(codedInvoice(null))).rejects.toMatchObject(
      warning("UNMAPPED_TAX_CODES")
    );
  });

  it("sends an untaxed invoice at the sales rate the company maps for no tax code", async () => {
    const payload = await taxPush({
      taxMappings: [taxMapping("noTaxCode:sales", "ZERORATEDOUTPUT", 0)],
      taxRates: [
        {
          TaxType: "ZERORATEDOUTPUT",
          Name: "Zero Rated Income",
          EffectiveRate: 0,
          CanApplyToRevenue: true
        }
      ],
      rows: {
        taxCode: [
          {
            id: "tc_uk20",
            companyId: "company-1",
            name: "UK 20%",
            active: true,
            calculationType: "Normal",
            usedForSales: true,
            usedForPurchase: false
          }
        ]
      }
    }).map(invoice());
    expect(payload.LineItems[0]?.TaxType).toBe("ZERORATEDOUTPUT");
  });

  it("does not read the tax rates for an untaxed invoice", async () => {
    const push = taxPush({});
    const payload = await push.map(invoice());
    expect(payload.LineItems[0]?.TaxType).toBe("NONE");
    expect(push.requests).toEqual([]);
  });
});

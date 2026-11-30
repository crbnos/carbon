// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { buildSalesDocumentComponents } from "../../../../core/sales-document-components";
import type { Accounting } from "../../../../core/types";
import { Rillet } from "../../models";
import {
  mapSalesInvoiceToRilletInvoice,
  planRilletInvoicePush
} from "../invoice";
import { RILLET_CUSTOMER_CUSTOM_REFERENCE_TYPE } from "../shared";

function invoice(): Accounting.SalesInvoice {
  return {
    id: "si_1",
    invoiceId: "INV-0001",
    companyId: "company-1",
    customerId: "cust-1",
    customerExternalId: "rillet-cust-1",
    status: "Submitted",
    currencyCode: "USD",
    baseCurrencyCode: "USD",
    baseCurrencyDecimalPlaces: 2,
    currencyDecimalPlaces: 2,
    headerShippingCost: 0,
    shippingRevenueAccountId: "acct-shipping",
    salesRevenueAccountId: "acct-sales",
    exchangeRate: 1,
    dateIssued: "2026-08-12",
    dateDue: "2026-09-11",
    datePaid: null,
    customerReference: null,
    subtotal: 100,
    totalTax: 0,
    totalDiscount: 0,
    totalAmount: 100,
    balance: 100,
    lines: [
      {
        id: "sil_1",
        invoiceLineType: "Part",
        itemId: "item-1",
        itemCode: "PART-001",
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
    updatedAt: "2026-08-12T00:00:00.000Z"
  };
}

describe("mapSalesInvoiceToRilletInvoice — external references", () => {
  it("tags the invoice and every item with a CUSTOMER_CUSTOM reference (rev-rec accepted type)", () => {
    const payload = mapSalesInvoiceToRilletInvoice({
      invoice: invoice(),
      document: buildSalesDocumentComponents(invoice()),
      shippingProductRemoteId: null,
      shippingAccountCode: null,
      customerRemoteId: "rillet-cust-1",
      salesProductRemoteId: "rillet-prod-1",
      serviceProductRemoteId: null,
      subsidiaryId: null,
      companyId: "company-1",
      documentUrl: "https://erp.example.test/x/sales-invoice/si_1"
    });

    // Invoice-level: keeps the carbon audit refs AND adds the rev-rec-accepted
    // CUSTOMER_CUSTOM reference so a Revenue-Recognition org accepts the invoice.
    expect(
      payload.external_references?.some(
        (ref) =>
          ref.type === RILLET_CUSTOMER_CUSTOM_REFERENCE_TYPE &&
          ref.id === "si_1"
      )
    ).toBe(true);

    // Every item carries a CUSTOMER_CUSTOM ref keyed by the Carbon line id
    // (rev-rec requires an accepted reference on the invoice items too).
    expect(payload.items).toHaveLength(1);
    expect(
      payload.items[0]?.external_references.some(
        (ref) =>
          ref.type === RILLET_CUSTOMER_CUSTOM_REFERENCE_TYPE &&
          ref.id === "sil_1:Merchandise"
      )
    ).toBe(true);
  });
});

function charges(): Accounting.SalesInvoice {
  const source = invoice();
  return {
    ...source,
    currencyCode: "EUR",
    exchangeRate: 0.8,
    headerShippingCost: 5,
    shippingRevenueAccountId: "acct-shipping",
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
function mapArguments(source = charges()) {
  return {
    invoice: source,
    document: buildSalesDocumentComponents(source),
    customerRemoteId: "customer-remote",
    salesProductRemoteId: "rillet-prod-1",
    serviceProductRemoteId: null as string | null,
    shippingProductRemoteId: "shipping-product",
    shippingAccountCode: "4010",
    subsidiaryId: null,
    companyId: "company-1",
    documentUrl: "https://erp.example.test/x/sales-invoice/si_1"
  };
}
describe("Rillet revenue recognition native sales components", () => {
  it("sends a discounted line's NET amount", () => {
    const source = charges();
    // 1 × 100 base list, 20% off → 80 base merchandise, 64 EUR at 0.8. Add-ons
    // and shipping are not discounted; tax is on the discounted merchandise.
    const payload = mapSalesInvoiceToRilletInvoice(
      mapArguments({
        ...source,
        subtotal: 113,
        totalTax: 11,
        totalAmount: 129,
        balance: 129,
        lines: [{ ...source.lines[0]!, discountPercent: 0.2, lineAmount: 80 }]
      })
    );
    expect(payload.items.map((line) => line.total_amount.amount)).toEqual([
      "64.00",
      "16.00",
      "2.40",
      "8.00",
      "4.00"
    ]);
    expect(payload.tax_amount).toEqual({ amount: "8.80", currency: "EUR" });
  });

  it("exports the document currency components with shipping revenue override and native header tax exactly once", () => {
    const payload = mapSalesInvoiceToRilletInvoice(mapArguments());
    expect(
      payload.items.map((line) => [
        line.product_id,
        line.total_amount.amount,
        line.revenue?.account_code
      ])
    ).toEqual([
      // Every merchandise line references the SAME synthetic sales product —
      // Carbon posts all merchandise revenue to one account, so a per-item
      // product carried no GL information and dragged in the parts catalog.
      ["rillet-prod-1", "80.00", undefined],
      ["rillet-prod-1", "16.00", undefined],
      ["rillet-prod-1", "2.40", undefined],
      ["shipping-product", "8.00", "4010"],
      ["shipping-product", "4.00", "4010"]
    ]);
    expect(payload.tax_amount).toEqual({ amount: "10.40", currency: "EUR" });
    expect(payload.items.every((line) => !line.tax_amount)).toBe(true);
    expect(
      payload.items.every((line) => line.total_amount.currency === "EUR")
    ).toBe(true);
    expect(payload.scope).toBe("REVENUE_RECOGNITION_ONLY");
    expect(payload.exchange_rate).toEqual({
      base: "EUR",
      target: "USD",
      rate: "1.25",
      date: "2026-08-12"
    });
    expect(
      payload.items.every(
        (item) =>
          item.revenue?.period?.start === "2026-08-12" &&
          item.revenue?.period?.end === "2026-08-12" &&
          item.revenue?.pattern === "DAILY"
      )
    ).toBe(true);
    expect(
      Rillet.InvoiceSchema.parse({ ...payload, id: "remote" }).items[3]?.revenue
        ?.account_code
    ).toBe("4010");
    expect(
      new Set(
        payload.items.flatMap((line) =>
          line.external_references.map((ref) => ref.id)
        )
      ).size
    ).toBe(5);
  });
  it.each([0, 3])(
    "uses %i decimal serialization for document net/native tax",
    (decimals) => {
      const source = charges();
      source.currencyDecimalPlaces = decimals;
      const payload = mapSalesInvoiceToRilletInvoice(mapArguments(source));
      expect(payload.tax_amount?.amount).toBe(decimals === 0 ? "10" : "10.400");
      // Merchandise converts to exactly 80 at rate 0.8, so largest-remainder
      // leaves it alone; the JPY rounding unit goes to the non-taxable add-on,
      // whose 2.4 is the only component carrying a fractional remainder.
      expect(payload.items[0]?.total_amount.amount).toBe(
        decimals === 0 ? "80" : "80.000"
      );
    }
  );
  it("does not need an item on a merchandise line, and never falls back to the shipping product", () => {
    // A merchandise line used to REQUIRE `itemId` because it resolved a
    // per-item Rillet product. It no longer does — the synthetic sales product
    // stands for the posted revenue account — so an item-less line (a manual
    // charge, a service line) must map cleanly rather than throwing.
    const source = charges();
    source.lines[0]!.itemId = null;
    const payload = mapSalesInvoiceToRilletInvoice(mapArguments(source));
    expect(payload.items[0]?.product_id).toBe("rillet-prod-1");
    expect(payload.items[0]?.product_id).not.toBe("shipping-product");

    // But an unresolved sales product still refuses: Rillet requires
    // `product_id`, so shipping the line without one would be rejected remotely
    // with nothing explaining why.
    expect(() =>
      mapSalesInvoiceToRilletInvoice({
        ...mapArguments(),
        salesProductRemoteId: null
      })
    ).toThrow();
  });
});

function plan(
  source: Accounting.SalesInvoice,
  accountCodes = new Map([["acct-shipping", "4010"]])
) {
  return planRilletInvoicePush({
    local: source,
    document: buildSalesDocumentComponents(source),
    accountCodes
  });
}

/** The invoice as the company's Rillet would be sent it. */
function push(source: Accounting.SalesInvoice) {
  const planned = plan(source);
  return {
    plan: planned,
    payload: mapSalesInvoiceToRilletInvoice({
      ...mapArguments(source),
      salesProductRemoteId: planned.salesRevenueAccountId && "sales-product",
      serviceProductRemoteId:
        planned.serviceRevenueAccountId && "service-product",
      shippingProductRemoteId: planned.shippingAccount && "shipping-product",
      shippingAccountCode: planned.shippingAccount?.code ?? null
    })
  };
}

describe("Rillet invoice push", () => {
  it("plans one product per posted revenue account", () => {
    const { plan, payload } = push(charges());
    expect(plan).toEqual({
      shippingAccount: { id: "acct-shipping", code: "4010" },
      salesRevenueAccountId: "acct-sales",
      serviceRevenueAccountId: null
    });
    expect(payload.items.map((item) => item.product_id)).toEqual([
      "sales-product",
      "sales-product",
      "sales-product",
      "shipping-product",
      "shipping-product"
    ]);
  });

  it("plans no shipping product for an invoice without shipping", () => {
    expect(plan(invoice(), new Map())).toEqual({
      shippingAccount: null,
      salesRevenueAccountId: "acct-sales",
      serviceRevenueAccountId: null
    });
  });

  it.each<[string, Partial<Accounting.SalesInvoice>, Map<string, string>?]>([
    ["shipping on an unmapped account", {}, new Map()],
    [
      "a fixed-asset disposal",
      { lines: [{ ...charges().lines[0]!, invoiceLineType: "Fixed Asset" }] }
    ],
    ["no posted sales account", { salesRevenueAccountId: null }],
    [
      "no posted service revenue account",
      { lines: [{ ...charges().lines[0]!, serviceJobId: "sj-1" }] }
    ]
  ])(
    "refuses %s in the plan, before any dependency is written",
    (_, source, codes) => {
      expect(() => plan({ ...charges(), ...source }, codes)).toThrow(
        expect.objectContaining({
          failure: expect.objectContaining({
            errorCode: "UNMAPPED_ACCOUNTS",
            warning: true
          })
        })
      );
    }
  );
});

describe("Rillet service job revenue", () => {
  it("maps a service job's lines to the Service Revenue product and a part line to the sales product", () => {
    const source = invoice();
    source.serviceRevenueAccountId = "acct-service";
    source.subtotal = 385;
    source.totalAmount = 385;
    source.balance = 385;
    source.lines.push({
      ...source.lines[0]!,
      id: "sil_labor",
      invoiceLineType: "Service",
      itemId: null,
      itemCode: null,
      description: "Labor",
      quantity: 3,
      unitPrice: 95,
      lineAmount: 285,
      serviceJobId: "sj-1"
    });
    const { plan, payload } = push(source);
    expect(plan.serviceRevenueAccountId).toBe("acct-service");
    expect(
      payload.items.map((item) => [
        item.description,
        item.product_id,
        item.total_amount.amount
      ])
    ).toEqual([
      ["Widget", "sales-product", "100.00"],
      ["Labor", "service-product", "285.00"]
    ]);
  });

  it("needs no sales account for a service-only invoice", () => {
    const source = invoice();
    source.salesRevenueAccountId = null;
    source.serviceRevenueAccountId = "acct-service";
    source.lines[0] = { ...source.lines[0]!, serviceJobId: "sj-1" };
    expect(plan(source).salesRevenueAccountId).toBeNull();
  });

  it("refuses a service line with no resolved service product", () => {
    const source = charges();
    source.lines[0] = { ...source.lines[0]!, serviceJobId: "sj-1" };
    expect(() =>
      mapSalesInvoiceToRilletInvoice({
        ...mapArguments(source),
        serviceProductRemoteId: null
      })
    ).toThrow();
  });
});

it("recognizes revenue and FX on the actual posting date when issue date differs", () => {
  const source = { ...charges(), postingDate: "2026-09-09" };
  const payload = mapSalesInvoiceToRilletInvoice(mapArguments(source));
  expect(payload.invoice_date).toBe("2026-09-09");
  expect(payload.exchange_rate?.date).toBe("2026-09-09");
  expect(
    payload.items.every(
      (item) =>
        item.revenue?.period?.start === "2026-09-09" &&
        item.revenue?.period?.end === "2026-09-09"
    )
  ).toBe(true);
});

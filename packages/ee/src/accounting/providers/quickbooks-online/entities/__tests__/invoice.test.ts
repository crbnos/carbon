// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { buildSalesDocumentComponents } from "../../../../core/sales-document-components";
import type { Accounting } from "../../../../core/types";
import { Qbo } from "../../models";
import {
  buildQboInvoice,
  buildQboInvoiceLines,
  deriveCarbonInvoiceStatus,
  planQboInvoicePush
} from "../invoice";
import type { QboInvoiceTaxCatalog } from "../invoice-tax";
import {
  buildQboDocNumberFields,
  pickDocumentCounterpart,
  QBO_DOC_NUMBER_MAX_LENGTH
} from "../shared";

const makeLine = (
  overrides?: Partial<Accounting.SalesInvoiceLine>
): Accounting.SalesInvoiceLine => ({
  id: "line-1",
  invoiceLineType: "Part",
  itemId: "item-1",
  itemCode: "PART-000123",
  description: "Widget Bracket",
  quantity: 3,
  unitPrice: 19.999,
  shippingCost: 0,
  addOnCost: 0,
  nonTaxableAddOnCost: 0,
  taxPercent: 0,
  lineAmount: 59.997,
  ...overrides
});

describe("buildQboInvoiceLines (invoice mapping fixture)", () => {
  it("builds SalesItemLineDetail lines with ItemRef + Qty/UnitPrice and a rounded Amount", () => {
    const lines = buildQboInvoiceLines(lineArguments([makeLine()], "77"));

    expect(lines).toEqual([
      {
        Description: "Widget Bracket",
        Amount: 60,
        DetailType: "SalesItemLineDetail",
        SalesItemLineDetail: {
          ItemRef: { value: "77" },
          Qty: 3,
          UnitPrice: 19.999,
          TaxCodeRef: { value: "NON" }
        }
      }
    ]);
  });

  it("sends a discounted line at its NET unit price, so Qty × UnitPrice = Amount", () => {
    const [line] = buildQboInvoiceLines(
      lineArguments(
        [
          makeLine({
            quantity: 4,
            unitPrice: 25,
            discountPercent: 0.2,
            lineAmount: 80
          })
        ],
        "77"
      )
    );
    expect(line?.Amount).toBe(80);
    expect(line?.SalesItemLineDetail?.Qty).toBe(4);
    expect(line?.SalesItemLineDetail?.UnitPrice).toBe(20);
    expect(
      (line?.SalesItemLineDetail?.Qty ?? 0) *
        (line?.SalesItemLineDetail?.UnitPrice ?? 0)
    ).toBe(line?.Amount);
  });

  it("gives a line with no Carbon item the synthetic sales item", () => {
    const lines = buildQboInvoiceLines(
      lineArguments(
        [
          makeLine({
            itemId: null,
            itemCode: null,
            description: "Expedite fee",
            quantity: 1,
            unitPrice: 50
          })
        ],
        "qbo-sales-item"
      )
    );

    // A line with no Carbon item still gets the synthetic sales item: QBO has
    // no per-line account override, so a revenue line without an ItemRef cannot
    // direct its GL at all.
    expect(lines[0]?.SalesItemLineDetail?.ItemRef).toEqual({
      value: "qbo-sales-item"
    });
    expect(lines[0]?.Amount).toBe(50);
  });
});

describe("buildQboDocNumberFields (21-char DocNumber cap)", () => {
  it("uses DocNumber when the readable id fits (boundary: exactly 21 chars)", () => {
    const id = "I".repeat(QBO_DOC_NUMBER_MAX_LENGTH);
    expect(buildQboDocNumberFields(id)).toEqual({
      DocNumber: id,
      PrivateNote: undefined,
      source: "docNumber"
    });
  });

  it("moves a longer id to PrivateNote and lets QBO auto-number", () => {
    const id = "INV-000000000000000042"; // 22 chars
    expect(id.length).toBe(QBO_DOC_NUMBER_MAX_LENGTH + 1);

    const fields = buildQboDocNumberFields(id);
    expect(fields.DocNumber).toBeUndefined();
    expect(fields.PrivateNote).toBe(`Carbon ${id}`);
    expect(fields.source).toBe("privateNote");
  });

  it("joins an extra note onto the PrivateNote carrier", () => {
    const id = "I".repeat(QBO_DOC_NUMBER_MAX_LENGTH + 1);
    expect(buildQboDocNumberFields(id, "Ref PO-9").PrivateNote).toBe(
      `Carbon ${id} | Ref PO-9`
    );
    expect(buildQboDocNumberFields("INV-42", "Ref PO-9")).toEqual({
      DocNumber: "INV-42",
      PrivateNote: "Ref PO-9",
      source: "docNumber"
    });
  });
});

describe("deriveCarbonInvoiceStatus (pull status from Balance/TotalAmt)", () => {
  it("derives Paid / Partially Paid / Submitted from the balance", () => {
    expect(deriveCarbonInvoiceStatus(100, 0)).toBe("Paid");
    expect(deriveCarbonInvoiceStatus(100, 40)).toBe("Partially Paid");
    expect(deriveCarbonInvoiceStatus(100, 100)).toBe("Submitted");
  });

  it("returns undefined when QBO reports no balance", () => {
    expect(deriveCarbonInvoiceStatus(100, undefined)).toBeUndefined();
  });
});

function fullInvoice(): Accounting.SalesInvoice {
  return {
    id: "invoice",
    invoiceId: "INV-1",
    companyId: "company",
    customerId: "customer",
    customerExternalId: null,
    status: "Submitted",
    currencyCode: "EUR",
    exchangeRate: 0.8,
    baseCurrencyCode: "USD",
    baseCurrencyDecimalPlaces: 2,
    currencyDecimalPlaces: 2,
    headerShippingCost: 5,
    shippingRevenueAccountId: "acct-shipping",
    salesRevenueAccountId: "acct-sales",
    dateIssued: "2026-09-07",
    dateDue: null,
    datePaid: null,
    customerReference: null,
    subtotal: 133,
    totalTax: 13,
    totalDiscount: 0,
    totalAmount: 151,
    balance: 151,
    updatedAt: "2026-09-07T00:00:00.000Z",
    lines: [
      makeLine({
        id: "line",
        quantity: 1,
        unitPrice: 100,
        convertedUnitPrice: 80,
        shippingCost: 10,
        addOnCost: 20,
        nonTaxableAddOnCost: 3,
        taxPercent: 0.1
      })
    ]
  };
}
function plan(
  local: Accounting.SalesInvoice,
  options: {
    country?: string;
    taxCodes?: QboInvoiceTaxCatalog["taxCodes"];
    accountRefs?: Map<string, Qbo.Ref>;
  } = {}
) {
  const document = buildSalesDocumentComponents(local);
  const country = options.country ?? "US";
  const result = planQboInvoicePush({
    local,
    document,
    catalog: {
      country,
      taxRates: [{ Id: "rate-ten", RateValue: 10 }],
      taxCodes: options.taxCodes ?? [
        {
          Id: "ten",
          SalesTaxRateList: {
            TaxRateDetail: [{ TaxRateRef: { value: "rate-ten" } }]
          }
        },
        ...(country === "US"
          ? [
              { Id: "TAX", Taxable: true },
              { Id: "NON", Taxable: false }
            ]
          : [{ Id: "zero", Taxable: false }])
      ]
    },
    mappings: undefined,
    accountRefs:
      options.accountRefs ??
      new Map([["acct-shipping", { value: "shipping-account" }]])
  });
  return { document, plan: result };
}

/** The invoice as the company's QuickBooks would be sent it. */
function push(
  local: Accounting.SalesInvoice,
  options?: Parameters<typeof plan>[1]
) {
  const planned = plan(local, options);
  const payload = buildQboInvoice({
    local,
    ...planned,
    customerRemoteId: "customer-remote",
    salesItemRemoteId: planned.plan.salesRevenueAccountId && "sales-item",
    serviceItemRemoteId: planned.plan.serviceRevenueAccountId && "service-item",
    shippingItemRemoteId: planned.plan.shippingAccountId && "shipping-item"
  });
  return { plan: planned.plan, payload };
}

/** Each line's amount and item. */
const lineItems = (payload: ReturnType<typeof push>["payload"]) =>
  payload.Line.map((line) => [
    line.Amount,
    line.SalesItemLineDetail?.ItemRef?.value
  ]);

describe("QBO invoice push", () => {
  it.each([
    ["US", undefined],
    ["GB", "TaxExcluded"]
  ])(
    "sends one tax detail, a shipping item and the reciprocal rate for %s",
    (country, globalTax) => {
      const { payload } = push(fullInvoice(), { country });
      expect(payload).toMatchObject({
        DocNumber: "INV-1",
        TxnDate: "2026-09-07",
        DueDate: "2026-10-07",
        CustomerRef: { value: "customer-remote" },
        CurrencyRef: { value: "EUR" },
        ExchangeRate: 1.25,
        TxnTaxDetail: { TotalTax: 10.4 }
      });
      expect(payload.GlobalTaxCalculation).toBe(globalTax);
      expect(lineItems(payload)).toEqual([
        // All three merchandise lines carry the SAME synthetic sales item —
        // Carbon posts every merchandise line to one revenue account.
        [80, "sales-item"],
        [16, "sales-item"],
        [2.4, "sales-item"],
        [8, "shipping-item"],
        [4, "shipping-item"]
      ]);
      expect(
        payload.Line.reduce((sum, line) => sum + line.Amount, 0) +
          payload.TxnTaxDetail!.TotalTax
      ).toBeCloseTo(120.8, 8);
      expect(
        Qbo.InvoiceSchema.parse({ ...payload, Id: "remote", SyncToken: "1" })
          .TxnTaxDetail?.TotalTax
      ).toBe(10.4);
    }
  );

  it.each<
    [
      string,
      Partial<Accounting.SalesInvoice>,
      Parameters<typeof plan>[1],
      string
    ]
  >([
    [
      "shipping on an unmapped account",
      {},
      { accountRefs: new Map() },
      "UNMAPPED_ACCOUNTS"
    ],
    [
      "tax QuickBooks has no code for",
      {},
      { taxCodes: [] },
      "UNMAPPED_TAX_CODES"
    ],
    [
      "a fixed-asset disposal",
      {
        lines: [{ ...fullInvoice().lines[0]!, invoiceLineType: "Fixed Asset" }]
      },
      {},
      "UNMAPPED_ACCOUNTS"
    ],
    [
      "no posted sales account",
      { salesRevenueAccountId: null },
      {},
      "UNMAPPED_ACCOUNTS"
    ],
    [
      "no posted service revenue account",
      {
        serviceRevenueAccountId: null,
        lines: [{ ...fullInvoice().lines[0]!, serviceJobId: "sj-1" }]
      },
      {},
      "UNMAPPED_ACCOUNTS"
    ]
  ])(
    "refuses %s in the plan, before any dependency is written",
    (_, source, options, errorCode) => {
      expect(() => plan({ ...fullInvoice(), ...source }, options)).toThrow(
        expect.objectContaining({
          failure: expect.objectContaining({ errorCode, warning: true })
        })
      );
    }
  );

  it("refuses a rate with no finite reciprocal", () => {
    expect(() =>
      plan({
        ...fullInvoice(),
        exchangeRate: Number.MIN_VALUE,
        lines: [{ ...fullInvoice().lines[0]!, convertedUnitPrice: null }]
      })
    ).toThrow(/exchange rate|finite/i);
  });

  it("plans no shipping item for an invoice without shipping", () => {
    const { plan, payload } = push(
      {
        ...fullInvoice(),
        headerShippingCost: 0,
        subtotal: 123,
        totalTax: 12,
        totalAmount: 135,
        balance: 135,
        lines: [{ ...fullInvoice().lines[0]!, shippingCost: 0 }]
      },
      { accountRefs: new Map() }
    );
    expect(payload.Line).toHaveLength(3);
    expect(plan).toMatchObject({
      shippingAccountId: null,
      salesRevenueAccountId: "acct-sales"
    });
  });
});

describe("QBO service job revenue", () => {
  it("maps a service job's lines to the Service Revenue item and needs no sales item", () => {
    const { plan, payload } = push({
      ...fullInvoice(),
      salesRevenueAccountId: null,
      serviceRevenueAccountId: "acct-service",
      lines: [{ ...fullInvoice().lines[0]!, serviceJobId: "sj-1" }]
    });
    expect(plan).toMatchObject({
      salesRevenueAccountId: null,
      serviceRevenueAccountId: "acct-service",
      shippingAccountId: "acct-shipping"
    });
    expect(lineItems(payload)).toEqual([
      [80, "service-item"],
      [16, "service-item"],
      [2.4, "service-item"],
      [8, "shipping-item"],
      [4, "shipping-item"]
    ]);
  });

  it("gives part lines the sales item and service lines the service item on one invoice", () => {
    const lines = buildQboInvoiceLines({
      ...lineArguments(
        [
          makeLine({ id: "part", quantity: 1, unitPrice: 50, lineAmount: 50 }),
          makeLine({
            id: "labor",
            invoiceLineType: "Service",
            itemId: null,
            itemCode: null,
            description: "Labor",
            quantity: 3,
            unitPrice: 95,
            lineAmount: 285,
            serviceJobId: "sj-1"
          })
        ],
        "sales-item"
      ),
      serviceItemRemoteId: "service-item"
    });
    expect(
      lines.map((line) => [
        line.Description,
        line.Amount,
        line.SalesItemLineDetail?.ItemRef?.value
      ])
    ).toEqual([
      ["Widget Bracket", 50, "sales-item"],
      ["Labor", 285, "service-item"]
    ]);
  });
});

function lineArguments(
  lines: Accounting.SalesInvoiceLine[],
  salesItemRemoteId: string | null
) {
  const source = fullInvoice();
  const subtotal = lines.reduce(
    (sum, line) =>
      sum + line.quantity * line.unitPrice * (1 - (line.discountPercent ?? 0)),
    0
  );
  const document = buildSalesDocumentComponents({
    ...source,
    currencyCode: "USD",
    exchangeRate: 1,
    headerShippingCost: 0,
    shippingRevenueAccountId: "acct-shipping",
    lines,
    subtotal,
    totalTax: 0,
    totalAmount: subtotal,
    balance: subtotal
  });
  return {
    document,
    salesItemRemoteId,
    serviceItemRemoteId: null,
    shippingItemRemoteId: null,
    lineTaxCodeRefs: new Map(
      document.components.map((line) => [line.id, { value: "NON" }])
    )
  };
}

describe("pickDocumentCounterpart", () => {
  const pick = (
    candidates: Array<{
      Id: string;
      TotalAmt?: number;
      CustomerRef?: { value: string };
    }>
  ) =>
    pickDocumentCounterpart({
      label: "invoice",
      docNumber: "AR000026",
      partyRemoteId: "61",
      total: 353.98,
      candidates
    });

  // Booked by hand before go-live, or made by a push whose response was
  // lost: one more create would book it twice.
  it("writes to the one QuickBooks has for this customer and total", () => {
    expect(
      pick([{ Id: "203", TotalAmt: 353.98, CustomerRef: { value: "61" } }])
    ).toEqual({ link: "203" });
  });

  // Live: an older company's invoices in the same QuickBooks company used
  // the same numbers; refusing them blocked every new invoice.
  it.each([
    ["has no document with the number", []],
    [
      "has the number only for another customer",
      [{ Id: "203", TotalAmt: 353.98, CustomerRef: { value: "59" } }]
    ]
  ])("creates when QuickBooks %s", (_, candidates) => {
    expect(pick(candidates)).toBeNull();
  });

  it.each([
    [
      "for this customer at another total",
      [{ Id: "203", TotalAmt: 900, CustomerRef: { value: "61" } }]
    ],
    [
      "twice for this customer",
      [
        { Id: "203", TotalAmt: 353.98, CustomerRef: { value: "61" } },
        { Id: "204", TotalAmt: 353.98, CustomerRef: { value: "61" } }
      ]
    ]
  ])("refuses a number QuickBooks already has %s", (_, candidates) => {
    expect(pick(candidates)).toMatchObject({
      conflict: { failure: { errorCode: "DOCUMENT_NUMBER_CONFLICT" } }
    });
  });
});

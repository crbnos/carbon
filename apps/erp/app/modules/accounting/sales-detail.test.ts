// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { buildSalesPostingLines } from "@carbon/database/sales-posting-amounts";
import { describe, expect, it } from "vitest";
import {
  queryReportRows,
  reportQueryError,
  type SalesDetailInvoice,
  type SalesDetailInvoiceLine,
  type SalesDetailMemo,
  salesDetailByCustomer,
  salesDetailDocumentDifferences,
  salesDetailInvoiceRows,
  salesDetailMemoRows,
  salesDetailShipments,
  salesDetailTotals,
  tieOutAccount
} from "./accounting.utils";

const MARCH = { startDate: "2026-03-01", endDate: "2026-03-31" };
const APRIL = { startDate: "2026-04-01", endDate: "2026-04-30" };

const line = (
  overrides: Partial<SalesDetailInvoiceLine> = {}
): SalesDetailInvoiceLine => ({
  id: "line-1",
  invoiceLineType: "Part",
  itemId: "item-1",
  itemReadableId: "BRACKET-10",
  itemName: "Bracket",
  description: "Bracket",
  unitOfMeasureCode: "EA",
  salesOrderId: "order-1",
  salesOrderNumber: "SO-1",
  locationId: "location-1",
  locationName: "Main",
  quantity: 10,
  unitPrice: 20,
  discountPercent: 0,
  shippingCost: 0,
  addOnCost: 0,
  nonTaxableAddOnCost: 0,
  taxPercent: 0,
  taxesShipping: false,
  orderShipments: [],
  ...overrides
});

const invoice = (
  overrides: Partial<SalesDetailInvoice> = {}
): SalesDetailInvoice => ({
  id: "invoice-1",
  invoiceId: "INV-1",
  customerId: "customer-1",
  customerName: "Customer One",
  customerReference: "PO-77",
  dateIssued: "2026-03-09",
  postingDate: "2026-03-10",
  voidDate: null,
  currencyCode: "USD",
  exchangeRate: 1,
  headerShipping: 0,
  shipments: [],
  lines: [line()],
  ...overrides
});

const memo = (overrides: Partial<SalesDetailMemo> = {}): SalesDetailMemo => ({
  id: "memo-1",
  memoId: "CM-1",
  direction: "Credit",
  customerId: "customer-1",
  customerName: "Customer One",
  reference: null,
  memoDate: "2026-03-12",
  postingDate: "2026-03-12",
  voidDate: null,
  currencyCode: "USD",
  exchangeRate: 1,
  amount: 110,
  taxAmount: 10,
  salesReturnOrderId: null,
  salesReturnOrderNumber: null,
  ...overrides
});

const shipment = (shipmentId: string, postingDate: string) => ({
  id: shipmentId.toLowerCase(),
  shipmentId,
  postingDate
});

describe("an invoice line in Sales Detail", () => {
  it("shows the discount, net sales, add-ons, freight, tax and total of a worked example", () => {
    // 10 × 20 = 200, less 10% = 180. Add-ons 15 + 5. Freight 12 on the line
    // and 8 on the invoice. Tax 10% of 180 + 15 + 12 + 8 = 21.50.
    const [row] = salesDetailInvoiceRows(
      invoice({
        headerShipping: 8,
        lines: [
          line({
            discountPercent: 0.1,
            addOnCost: 15,
            nonTaxableAddOnCost: 5,
            shippingCost: 12,
            taxPercent: 0.1,
            taxesShipping: true
          })
        ]
      }),
      MARCH
    );
    expect(row).toMatchObject({
      discountAmount: 20,
      netSales: 180,
      addOns: 20,
      freight: 20,
      tax: 21.5,
      total: 241.5,
      documentTotal: 241.5
    });
  });

  it("splits invoice shipping over three lines without losing the last cent", () => {
    const rows = salesDetailInvoiceRows(
      invoice({
        headerShipping: 10,
        lines: ["a", "b", "c"].map((id) => line({ id }))
      }),
      MARCH
    );
    expect(rows.map((row) => row.freight)).toEqual([3.33333, 3.33333, 3.33334]);
    expect(salesDetailTotals(rows).total).toBe(610);
  });

  // The posting writes the ledger; the report only repeats its arithmetic. A
  // fraction that rounds differently would show as a false tie-out difference.
  it.each([
    { quantity: 3, unitPrice: 0.33333, discountPercent: 0.07 },
    { quantity: 7.77777, unitPrice: 1.23457, taxPercent: 0.0825 },
    { quantity: -2, unitPrice: 19.99, discountPercent: 0.15, taxPercent: 0.2 },
    {
      quantity: 1.5,
      unitPrice: 333.33333,
      discountPercent: 0.125,
      addOnCost: 0.00007,
      shippingCost: 1.11111,
      taxPercent: 0.0725
    }
  ])("adds up to the receivable its posting books: %o", (amounts) => {
    const source = line(amounts);
    const [row] = salesDetailInvoiceRows(invoice({ lines: [source] }), MARCH);
    const account = (id: string, accountClass: string) => ({
      id,
      class: accountClass,
      active: true,
      isGroup: false,
      companyGroupId: "group"
    });
    const posted = buildSalesPostingLines({
      line: source,
      context: {
        companyId: "company",
        companyGroupId: "group",
        documentId: "invoice-1",
        journalLineReference: "reference"
      },
      accounts: {
        receivables: account("receivable", "Asset"),
        sales: account("sales", "Revenue"),
        shipping: account("shipping", "Revenue"),
        tax: account("tax", "Liability")
      },
      metadata: {
        customerTypeId: null,
        itemPostingGroupId: null,
        itemId: null,
        locationId: null,
        costCenterId: null,
        fixedAssetClassId: null
      }
    });
    const amountOf = (accountId: string) =>
      posted.lines.find((entry) => entry.accountId === accountId)?.amount ?? 0;
    expect(row!.total).toBe(amountOf("receivable"));
    expect(row!.netSales + row!.addOns).toBeCloseTo(amountOf("sales"), 8);
    expect(row!.freight).toBe(amountOf("shipping"));
    expect(row!.tax).toBe(amountOf("tax"));
  });

  it("converts the total to the invoice's currency at its stored rate", () => {
    const [row] = salesDetailInvoiceRows(
      invoice({ currencyCode: "EUR", exchangeRate: 0.8 }),
      MARCH
    );
    expect(row).toMatchObject({ total: 200, documentTotal: 160 });
  });

  it("shows a zero line and leaves a comment out", () => {
    const rows = salesDetailInvoiceRows(
      invoice({
        lines: [
          line({ id: "free", unitPrice: 0 }),
          line({ id: "comment", invoiceLineType: "Comment" })
        ]
      }),
      MARCH
    );
    expect(rows.map((row) => [row.id, row.total])).toEqual([["free", 0]]);
  });
});

describe("a void in Sales Detail", () => {
  const voided = invoice({ voidDate: "2026-04-02" });

  it("leaves the invoice in its own month", () => {
    expect(
      salesDetailInvoiceRows(voided, MARCH).map((row) => [row.type, row.total])
    ).toEqual([["Invoice", 200]]);
  });

  it("is a negative row in the month it posted", () => {
    const rows = salesDetailInvoiceRows(voided, APRIL);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: "Void",
      postingDate: "2026-04-02",
      documentNumber: "INV-1",
      quantity: -10,
      unitPrice: 20,
      netSales: -200,
      total: -200
    });
  });

  it("nets to zero with its invoice in one period", () => {
    const rows = salesDetailInvoiceRows(
      invoice({
        voidDate: "2026-03-20",
        headerShipping: 9.99,
        lines: [line({ taxPercent: 0.07, discountPercent: 0.03 })]
      }),
      MARCH
    );
    expect(rows.map((row) => row.type)).toEqual(["Invoice", "Void"]);
    expect(salesDetailTotals(rows)).toEqual({
      discountAmount: 0,
      netSales: 0,
      addOns: 0,
      freight: 0,
      tax: 0,
      total: 0
    });
  });
});

describe("a memo in Sales Detail", () => {
  it("takes sales and tax back when it is a credit", () => {
    const [row] = salesDetailMemoRows(memo(), MARCH);
    expect(row).toMatchObject({
      type: "Credit Memo",
      netSales: -100,
      tax: -10,
      total: -110,
      quantity: null,
      itemId: null
    });
  });

  it("adds sales when it is a debit, in base currency", () => {
    const [row] = salesDetailMemoRows(
      memo({ direction: "Debit", exchangeRate: 0.5, currencyCode: "EUR" }),
      MARCH
    );
    expect(row).toMatchObject({
      type: "Debit Memo",
      netSales: 200,
      tax: 20,
      total: 220,
      documentTotal: 110
    });
  });

  it("is given back by its void", () => {
    const rows = salesDetailMemoRows(memo({ voidDate: "2026-04-01" }), APRIL);
    expect(rows.map((row) => [row.type, row.total])).toEqual([["Void", 110]]);
  });
});

describe("the shipments behind an invoice line", () => {
  const orderShipments = [
    shipment("SHP-1", "2026-03-02"),
    shipment("SHP-2", "2026-03-08"),
    shipment("SHP-3", "2026-03-15")
  ];

  it("are the order line's, up to the day the invoice posted, newest first", () => {
    expect(
      salesDetailShipments("2026-03-10", [], orderShipments).map(
        (entry) => entry.shipmentId
      )
    ).toEqual(["SHP-2", "SHP-1"]);
  });

  it("are the invoice's own when it has one, whatever its date", () => {
    expect(
      salesDetailShipments(
        "2026-03-10",
        [shipment("SHP-3", "2026-03-15")],
        orderShipments
      ).map((entry) => entry.shipmentId)
    ).toEqual(["SHP-3"]);
  });
});

describe("the documents that differ from the ledger", () => {
  const rows = salesDetailInvoiceRows(invoice(), MARCH);
  const receivable = (documentId: string, amount: number) => ({
    documentType: "Invoice" as const,
    documentId,
    description: `Sales Invoice ${documentId}`,
    amount
  });

  it("are none when each receivable agrees", () => {
    expect(
      salesDetailDocumentDifferences(rows, [receivable("invoice-1", 200)])
    ).toEqual([]);
  });

  it("include a document on either side only, largest first", () => {
    expect(
      salesDetailDocumentDifferences(rows, [receivable("invoice-9", 50)])
    ).toEqual([
      {
        documentType: "Invoice",
        documentId: "invoice-1",
        documentNumber: "INV-1",
        report: 200,
        ledger: 0,
        difference: 200
      },
      {
        documentType: "Invoice",
        documentId: "invoice-9",
        documentNumber: "Sales Invoice invoice-9",
        report: 0,
        ledger: 50,
        difference: -50
      }
    ]);
  });
});

it("an account ties when its documents and other sources make the trial balance", () => {
  const account = { accountId: "4010", number: "4010", name: "Sales" };
  const other = [
    { sourceType: "Manual", amount: -25 },
    { sourceType: "Revenue Recognition", amount: 75 }
  ];
  expect(tieOutAccount(account, 1000, other, 1050).difference).toBe(0);
  expect(tieOutAccount(account, 1000, other, 1060).difference).toBe(10);
});

it("totals each customer, counting an invoice and its void once", () => {
  const rows = [
    ...salesDetailInvoiceRows(invoice({ voidDate: "2026-03-20" }), MARCH),
    ...salesDetailInvoiceRows(
      invoice({
        id: "invoice-2",
        customerId: "customer-2",
        customerName: "Another Customer"
      }),
      MARCH
    )
  ];
  expect(
    salesDetailByCustomer(rows).map((customer) => [
      customer.customerName,
      customer.documents,
      customer.total
    ])
  ).toEqual([
    ["Another Customer", 1, 200],
    ["Customer One", 1, 0]
  ]);
});

describe("filters and sorts of a close report", () => {
  const rows = [
    { id: "a", customerId: "c1", total: 5, shipDate: "2026-03-02" },
    { id: "b", customerId: "c2", total: 100, shipDate: null },
    { id: "c", customerId: "c3", total: 20, shipDate: "2026-03-09" }
  ];
  const ids = (query: Parameters<typeof queryReportRows>[1]) =>
    queryReportRows(rows, query, (row) => [row.id]).map((row) => row.id);

  it.each([
    ["eq", "customerId", "c2", ["b"]],
    ["neq", "customerId", "c2", ["a", "c"]],
    ["in", "customerId", "c1,c3", ["a", "c"]],
    ["gt", "total", "9", ["b", "c"]],
    ["between", "shipDate", "2026-03-01,2026-03-05", ["a"]],
    ["between", "shipDate", "2026-03-05,", ["c"]]
  ])("%s matches %s against %s", (operator, column, value, expected) => {
    expect(ids({ filters: [{ column, operator, value }] })).toEqual(expected);
  });

  it.each([
    ["total", true, ["a", "c", "b"]],
    ["total", false, ["b", "c", "a"]],
    ["shipDate", true, ["a", "c", "b"]],
    ["shipDate", false, ["c", "a", "b"]]
  ])(
    "sorts %s (ascending: %s) with a blank last",
    (sortBy, sortAsc, expected) => {
      expect(ids({ sorts: [{ sortBy, sortAsc }] })).toEqual(expected);
    }
  );

  it("refuses a filter or sort it cannot apply, rather than ignore it", () => {
    const filter = { column: "total", operator: "eq", value: "1" };
    expect(reportQueryError({ filters: [filter] }, ["total"])).toBeNull();
    expect(reportQueryError({ filters: [filter] }, ["id"])).toBe(
      "Cannot filter by total"
    );
    expect(
      reportQueryError({ filters: [{ ...filter, operator: "near" }] }, [
        "total"
      ])
    ).toBe("Invalid filter operator: near");
    for (const value of [undefined, ""]) {
      expect(
        reportQueryError({ filters: [{ ...filter, value }] }, ["total"])
      ).toBe("The filter on total has no value");
    }
    expect(
      reportQueryError({ sorts: [{ sortBy: "x", sortAsc: true }] }, ["total"])
    ).toBe("Cannot sort by x");
  });
});

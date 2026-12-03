// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { billSendsTax } from "./bill-tax-plan";
import {
  billDocumentTotal,
  type CostingLine,
  costingFromRows,
  type PostedBillRow,
  resolveCostingLineTax,
  splitBillPosting,
  toTransactionCurrencyLines
} from "./document-costing";

// The reads (company, provider, currency group, Posted journals only) are
// covered against Postgres by
// tests/integration/integrations/accounting-sync/bill-costing.ee.test.ts.

const row = (overrides: Partial<PostedBillRow> = {}): PostedBillRow => ({
  id: "jl-1",
  accountId: "acct_grir",
  amount: 300,
  description: "GR/IR Clearing",
  documentLineReference: null,
  accountClass: "Asset",
  ...overrides
});
const control = row({
  id: "ap",
  accountId: "acct_ap",
  description: "Accounts Payable",
  accountClass: "Liability"
});

describe("splitBillPosting", () => {
  it.each(["Accounts Payable", "IC Payables"])(
    "sets the original %s aside, not a cost on the same account",
    (description) => {
      const ap = { ...control, description };
      const cost = row({
        accountId: "acct_ap",
        description: "Explicit account charge"
      });
      expect(splitBillPosting("pi_1", [cost, ap])).toEqual({
        controls: [ap],
        costingRows: [cost]
      });
    }
  );

  it.each<[string, PostedBillRow[]]>([
    ["nothing posted", []],
    ["no control line", [row()]],
    ["a control with no account", [{ ...control, accountId: null }]],
    ["a cost with no account", [row({ accountId: null }), control]]
  ])("stops with the retryable Warning on %s", (_, rows) => {
    expect(() => splitBillPosting("pi_1", rows)).toThrow(
      expect.objectContaining({
        failure: expect.objectContaining({
          errorCode: "UNMAPPED_ACCOUNTS",
          warning: true,
          metadata: expect.objectContaining({ billId: "pi_1" })
        })
      })
    );
  });
});

describe("costingFromRows", () => {
  const costing = (
    costingRows: PostedBillRow[],
    facts: Partial<Parameters<typeof costingFromRows>[0]> = {}
  ) =>
    costingFromRows({
      costingRows,
      invoiceLines: [],
      dimensionsByLine: new Map(),
      sourceItemByPoLine: new Map(),
      ...facts
    });

  it("signs each line by its account's class, debit positive", () => {
    expect(
      costing([
        row(),
        row({ id: "jl-2", accountClass: "Expense", amount: "20" }),
        row({ id: "jl-3", accountClass: "Liability", amount: 20 })
      ]).map((line) => line.amount)
    ).toEqual([300, 20, -20]);
  });

  it("names the item of a PO-backed line, and none on a variance line", () => {
    const item = { id: "item-1", code: "WIDGET-1", name: "Widget" };
    expect(
      costing(
        [
          row({ documentLineReference: "purchase-invoice:pol-1" }),
          row({ id: "jl-2", description: "Purchase Price Variance" })
        ],
        { sourceItemByPoLine: new Map([["pol-1", item]]) }
      )
    ).toEqual([
      {
        id: "jl-1",
        accountId: "acct_grir",
        amount: 300,
        description: "GR/IR Clearing",
        sourceItem: item,
        tax: null
      },
      {
        id: "jl-2",
        accountId: "acct_grir",
        amount: 300,
        description: "Purchase Price Variance",
        tax: null
      }
    ]);
  });

  it("carries the line's dimensions", () => {
    const dimensions = [{ dimensionId: "dim_loc", valueId: "loc_hq" }];
    expect(
      costing([row()], { dimensionsByLine: new Map([["jl-1", dimensions]]) })
    ).toMatchObject([{ dimensions }]);
  });

  it("flags the Tax Paid and Reverse Charge Tax legs by their posting role", () => {
    const lines = costing(
      [
        row(),
        row({ id: "paid", description: "Tax Paid", amount: 200 }),
        row({
          id: "rc",
          description: "Reverse Charge Tax",
          accountClass: "Liability",
          amount: 200
        })
      ],
      {
        invoiceLines: [
          {
            id: "pil-1",
            purchaseOrderLineId: null,
            accountId: null,
            taxCodeId: "uk20",
            taxPercent: "0.2"
          }
        ]
      }
    );
    expect(
      lines.map((line) => [
        line.id,
        line.amount,
        line.taxLeg ?? false,
        line.reverseChargeLeg ?? false,
        line.tax
      ])
    ).toEqual([
      ["jl-1", 300, false, false, { taxCodeId: "uk20", taxPercent: 0.2 }],
      ["paid", 200, true, false, null],
      ["rc", -200, false, true, null]
    ]);
    expect(billSendsTax(lines)).toBe(false);
  });
});

it("totals a bill's lines with their shipping and tax, and its delivery once", () => {
  const line = {
    quantity: 2,
    supplierUnitPrice: "32",
    supplierShippingCost: 4,
    supplierTaxAmount: 8
  };
  expect(billDocumentTotal([line], { supplierShippingCost: 4 }, 2)).toBe(80);
  expect(billDocumentTotal([line, line], undefined, 2)).toBe(152);
});

describe("toTransactionCurrencyLines", () => {
  const line = (id: string, amount: number): CostingLine => ({
    id,
    accountId: `acct_${id}`,
    amount,
    description: id
  });
  it("multiplies base amounts by foreign per base rate", () => {
    expect(
      toTransactionCurrencyLines([line("a", 100)], {
        exchangeRate: 0.8,
        documentTotal: 80,
        decimalPlaces: 2
      })[0]?.amount
    ).toBe(80);
  });
  it("assigns rounding residual to the largest magnitude deterministically", () => {
    const result = toTransactionCurrencyLines([line("a", 100), line("b", 10)], {
      exchangeRate: 1 / 3,
      documentTotal: 36.67,
      decimalPlaces: 2
    });
    expect(result.map((l) => l.amount)).toEqual([33.34, 3.33]);
  });
  it("rounds identity rate and preserves labels, dimensions and negative variance", () => {
    const source = {
      ...line("a", 100.004),
      dimensions: [{ dimensionId: "d", valueId: "v" }]
    };
    expect(
      toTransactionCurrencyLines([source, line("ppv", -20.001)], {
        exchangeRate: 1,
        documentTotal: 80,
        decimalPlaces: 2
      })
    ).toEqual([{ ...source, amount: 100 }, line("ppv", -20)]);
  });
  it.each([
    [0, 80],
    [3, 80.003]
  ])("uses document scale %i", (decimalPlaces, total) => {
    expect(
      toTransactionCurrencyLines([line("a", total / 0.8)], {
        exchangeRate: 0.8,
        documentTotal: total,
        decimalPlaces
      })[0]?.amount
    ).toBe(total);
  });
  it("does not round the base sum to cents before conversion", () => {
    expect(
      toTransactionCurrencyLines([line("a", 0.005), line("b", 0.005)], {
        exchangeRate: 16000,
        documentTotal: 160,
        decimalPlaces: 2
      }).map((l) => l.amount)
    ).toEqual([80, 80]);
  });
  it("rejects an economic mismatch instead of hiding it in a residual", () => {
    expect(() =>
      toTransactionCurrencyLines([line("a", 100)], {
        exchangeRate: 0.8,
        documentTotal: 90,
        decimalPlaces: 2
      })
    ).toThrow(/total|reconcil/i);
  });
  it.each([0, -1, Number.NaN, Number.POSITIVE_INFINITY])(
    "rejects invalid rate %s",
    (exchangeRate) => {
      expect(() =>
        toTransactionCurrencyLines([line("a", 100)], {
          exchangeRate,
          documentTotal: 80,
          decimalPlaces: 2
        })
      ).toThrow();
    }
  );
  it("rejects nonfinite amounts and invalid precision", () => {
    expect(() =>
      toTransactionCurrencyLines([line("a", Infinity)], {
        exchangeRate: 1,
        documentTotal: 80,
        decimalPlaces: 2
      })
    ).toThrow();
    expect(() =>
      toTransactionCurrencyLines([line("a", 100)], {
        exchangeRate: 1,
        documentTotal: 100,
        decimalPlaces: -1
      })
    ).toThrow();
  });
  it("rejects an authoritative total outside its document precision", () => {
    expect(() =>
      toTransactionCurrencyLines([line("a", 80.003)], {
        exchangeRate: 1,
        documentTotal: 80.003,
        decimalPlaces: 2
      })
    ).toThrow(/precision/);
  });
  it("allows an empty zero document", () => {
    expect(
      toTransactionCurrencyLines([], {
        exchangeRate: 1,
        documentTotal: 0,
        decimalPlaces: 2
      })
    ).toEqual([]);
  });
});

describe("bill tax", () => {
  it("still refuses a cost gap once the tax legs are set aside", () => {
    expect(() =>
      toTransactionCurrencyLines(
        [{ id: "cost", accountId: "x", amount: 990, description: null }],
        {
          exchangeRate: 1,
          documentTotal: 1200,
          decimalPlaces: 2,
          taxLegs: [
            { id: "tax", accountId: "t", amount: 200, description: null }
          ]
        }
      )
    ).toThrow(/does not reconcile/);
  });

  const lines = [
    {
      id: "po-line",
      purchaseOrderLineId: "po-1",
      accountId: null,
      taxCodeId: "uk20",
      taxPercent: 0.2
    },
    {
      id: "gl-line",
      purchaseOrderLineId: null,
      accountId: "travel",
      taxCodeId: "exempt",
      taxPercent: 0
    }
  ];
  const taxOf = resolveCostingLineTax(lines);

  it("ties a PO-backed leg to its purchase-order line's tax", () => {
    expect(taxOf({ purchaseOrderLineId: "po-1", accountId: "grni" })).toEqual({
      taxCodeId: "uk20",
      taxPercent: 0.2
    });
  });

  it("ties a direct leg to the direct line on its account", () => {
    expect(
      taxOf({ purchaseOrderLineId: null, accountId: "travel" })
    ).toMatchObject({ taxCodeId: "exempt", taxPercent: 0 });
  });

  it("leaves a leg it cannot tie to one tax unresolved", () => {
    expect(taxOf({ purchaseOrderLineId: null, accountId: "other" })).toBeNull();
    const conflicting = resolveCostingLineTax([
      { ...lines[1]!, id: "a" },
      { ...lines[1]!, id: "b", taxCodeId: "uk20", taxPercent: 0.2 }
    ]);
    expect(
      conflicting({ purchaseOrderLineId: null, accountId: "travel" })
    ).toBeNull();
  });

  it("gives every leg the bill's one tax when all lines share it", () => {
    const one = resolveCostingLineTax([lines[0]!]);
    expect(
      one({ purchaseOrderLineId: null, accountId: "variance" })
    ).toMatchObject({ taxCodeId: "uk20", taxPercent: 0.2 });
  });
});

/**
 * `planBillTaxLines`: the recoverable tax of each code comes from the tax
 * ledger, never from a leg's amount, which also holds the non-recoverable
 * tax and the leg's share of the untaxed header freight.
 */

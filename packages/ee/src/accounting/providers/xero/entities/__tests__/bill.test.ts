// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { afterEach, describe, expect, it, vi } from "vitest";
import {
  type BillTaxLine,
  planBillTaxLines
} from "../../../../core/bill-tax-plan";
import type {
  BillTaxLedgerRow,
  CostingLine
} from "../../../../core/document-costing";
import { JournalEntrySyncError } from "../../../../core/posting";
import {
  buildTaxCodeMappingLookup,
  NO_TAX_CODE_MAPPING_ID
} from "../../../../core/tax-mapping";
import type { Accounting } from "../../../../core/types";
import type { Xero } from "../../models";
import { toXeroTaxRateOptions } from "../../provider";
import type { XeroTaxContext } from "../../tax";
import { BillSyncer, buildXeroBill } from "../bill";
import { buildXeroBillLineItems } from "../bill-lines";
import { warning, xeroPush } from "./xero-push-test-fixture";

afterEach(() => vi.unstubAllGlobals());

/**
 * Xero ACCPAY bills are an account-costed replay of the posted Purchase
 * Invoice journal: AccountCode = the journal's mapped account, tax-neutral
 * (TaxType NONE), transaction-currency amounts with CurrencyRate pinned.
 */

const CODES: ReadonlyMap<string, string> = new Map([
  ["acct_grir", "2125"],
  ["acct_ppv", "5210"]
]);

/** A UK organisation's purchase rates, as GET /TaxRates returns them. */
const XERO_TAX_RATES: Xero.TaxRate[] = [
  {
    TaxType: "INPUT2",
    Name: "20% (VAT on Expenses)",
    EffectiveRate: 20,
    CanApplyToRevenue: false,
    CanApplyToExpenses: true
  },
  { TaxType: "NONE", Name: "No VAT", EffectiveRate: 0 }
];

/** "UK Standard 20%" mapped to INPUT2 for purchases. */
const TAX_CONTEXT: XeroTaxContext = {
  mappings: buildTaxCodeMappingLookup([
    {
      taxCodeId: "tc_uk20",
      direction: "purchase",
      externalId: "INPUT2",
      externalName: "20% (VAT on Expenses)",
      externalRate: 0.2
    }
  ]),
  options: toXeroTaxRateOptions(XERO_TAX_RATES),
  catalogLoaded: true,
  reverseChargeCodeIds: new Set(),
  noTaxCodeFallback: new Set(),
  accountClassByCode: new Map()
};

/** A cost leg whose invoice line is at 20%. */
const taxedLeg = (
  id: string,
  amount: number,
  accountId = "acct_grir"
): CostingLine => ({
  id,
  accountId,
  amount,
  description: "GR/IR Clearing",
  tax: { taxCodeId: "tc_uk20", taxPercent: 0.2 }
});

/** The tax ledger's recoverable tax of one code, base currency. */
const recoverable = (
  taxCodeId: string,
  recoverableAmount: number
): BillTaxLedgerRow => ({
  documentLineId: "pil-1",
  taxCodeId,
  taxCodeComponentId: null,
  taxPercent: 0.2,
  taxableAmount: recoverableAmount / 0.2,
  taxAmount: recoverableAmount,
  recoverableAmount
});

/** Legs replayed one line each, at no tax. */
const untaxed = (legs: CostingLine[]): BillTaxLine[] =>
  legs.map((leg) => ({ leg, amount: leg.amount, tax: null }));

const taxPaidLeg = (id: string, amount: number): CostingLine => ({
  id,
  accountId: "acct_tax_paid",
  amount,
  description: "Tax Paid",
  taxLeg: true,
  tax: null
});

/** Plans and builds like the syncer, without a database. */
const xeroBillLines = (
  lines: CostingLine[],
  documentTotal: number,
  taxLedger: BillTaxLedgerRow[],
  context: XeroTaxContext = TAX_CONTEXT
) => {
  const plan = planBillTaxLines(
    { lines, taxLedger, exchangeRate: 1, documentTotal, decimalPlaces: 2 },
    { id: "pi_1", label: "bill AP000001" }
  );
  return buildXeroBillLineItems({
    bill: bill(),
    lines: plan.lines,
    accountCodesById: CODES,
    tax: plan.sendsTax ? { context, decimalPlaces: 2 } : undefined
  });
};

const bill = (overrides: Partial<Accounting.Bill> = {}): Accounting.Bill =>
  ({
    id: "pi_1",
    companyId: "company-1",
    invoiceId: "AP000001",
    supplierId: "sup_1",
    supplierExternalId: "contact-1",
    status: "Pending",
    dateIssued: "2026-08-04",
    dateDue: null,
    datePaid: null,
    currencyCode: "USD",
    exchangeRate: 1,
    subtotal: 300,
    totalTax: 0,
    totalDiscount: 0,
    totalAmount: 300,
    balance: 300,
    supplierReference: null,
    lines: [],
    updatedAt: "2026-08-04T00:00:00.000Z",
    ...overrides
  }) as unknown as Accounting.Bill;

describe("buildXeroBillLineItems (account-costed journal replay)", () => {
  it("maps to the journal account codes, TaxType NONE, item label, ItemCode only for known-non-tracked", () => {
    const costingLines: CostingLine[] = [
      {
        id: "jl-1",
        accountId: "acct_grir",
        amount: 280,
        description: "GR/IR Clearing",
        sourceItem: { id: "item-1", code: "WIDGET-1", name: "Widget" }
      },
      {
        id: "jl-2",
        accountId: "acct_ppv",
        amount: 20,
        description: "Purchase Price Variance"
      }
    ];

    const lines = buildXeroBillLineItems({
      bill: bill(),
      lines: untaxed(costingLines),
      accountCodesById: CODES,
      nonTrackedItemIds: new Set(["item-1"])
    });

    expect(lines).toEqual([
      {
        Description: "WIDGET-1 Widget",
        LineAmount: 280,
        AccountCode: "2125",
        TaxType: "NONE",
        ItemCode: "WIDGET-1"
      },
      {
        Description: "Purchase Price Variance",
        LineAmount: 20,
        AccountCode: "5210",
        TaxType: "NONE"
      }
    ]);
  });

  it("omits ItemCode when the item is not known non-tracked", () => {
    const lines = buildXeroBillLineItems({
      bill: bill(),
      lines: untaxed([
        {
          id: "jl-1",
          accountId: "acct_grir",
          amount: 280,
          description: "GR/IR",
          sourceItem: { id: "item-1", code: "WIDGET-1", name: "Widget" }
        }
      ]),
      accountCodesById: CODES
      // nonTrackedItemIds omitted → nothing known non-tracked
    });
    expect("ItemCode" in lines[0]!).toBe(false);
  });

  it("passes a negative (credit PPV) line through", () => {
    const lines = buildXeroBillLineItems({
      bill: bill(),
      lines: untaxed([
        {
          id: "jl-1",
          accountId: "acct_grir",
          amount: 300,
          description: "GR/IR"
        },
        { id: "jl-2", accountId: "acct_ppv", amount: -20, description: "PPV" }
      ]),
      accountCodesById: CODES
    });
    expect(lines[1]?.LineAmount).toBe(-20);
  });

  it("warns (UNMAPPED_ACCOUNTS) on an unmapped account", () => {
    try {
      buildXeroBillLineItems({
        bill: bill(),
        lines: untaxed([
          {
            id: "jl-1",
            accountId: "acct_grir",
            amount: 300,
            description: "GR/IR"
          }
        ]),
        accountCodesById: new Map()
      });
      expect.unreachable("should have thrown");
    } catch (error) {
      const failure = (error as JournalEntrySyncError).failure;
      expect(failure.errorCode).toBe("UNMAPPED_ACCOUNTS");
      expect(failure.warning).toBe(true);
    }
  });

  it("warns when the bill has no posted journal", () => {
    expect(() =>
      buildXeroBillLineItems({
        bill: bill(),
        lines: untaxed([]),
        accountCodesById: CODES
      })
    ).toThrowError(JournalEntrySyncError);
  });
});

// Table-dispatching Kysely fake for the mapToRemote drive.
describe("buildXeroBill", () => {
  const payload = (
    costing: Partial<Parameters<typeof buildXeroBill>[0]["costing"]> = {},
    overrides: Partial<Accounting.Bill> = {},
    TaxType = "NONE"
  ) =>
    buildXeroBill({
      local: bill(overrides),
      costing: {
        currencyCode: "USD",
        exchangeRate: 1,
        baseCurrencyCode: "USD",
        ...costing
      },
      existingRemoteId: null,
      contactId: "contact-1",
      lineItems: [{ LineAmount: 80, AccountCode: "2125", TaxType }]
    });

  // Xero computes the totals from the lines, and a tax-neutral replay states
  // neither line tax nor LineAmountTypes.
  it("sends a tax-neutral base-currency bill with no rate and no totals", () => {
    expect(payload()).toEqual({
      InvoiceID: null,
      Type: "ACCPAY",
      InvoiceNumber: "AP000001",
      Reference: undefined,
      Contact: { ContactID: "contact-1" },
      Date: "2026-08-04",
      DueDate: "2026-09-03",
      Status: "SUBMITTED",
      CurrencyCode: "USD",
      CurrencyRate: undefined,
      LineItems: [{ LineAmount: 80, AccountCode: "2125", TaxType: "NONE" }]
    });
  });

  it.each([0.8, 1])("pins a foreign rate of %d", (exchangeRate) => {
    expect(payload({ currencyCode: "EUR", exchangeRate })).toMatchObject({
      CurrencyCode: "EUR",
      CurrencyRate: exchangeRate
    });
  });

  // Xero creates a bill only as DRAFT, SUBMITTED or AUTHORISED; it marks one
  // PAID itself once the payment push applies the payments.
  it.each(["Paid", "Partially Paid"] as const)(
    "sends a %s bill as AUTHORISED",
    (status) => {
      expect(payload({}, { status }).Status).toBe("AUTHORISED");
    }
  );

  it("states lines with a mapped rate net of their tax", () => {
    expect(payload({}, {}, "INPUT2").LineAmountTypes).toBe("Exclusive");
  });
});

describe("BillSyncer", () => {
  const billPush = (options: Parameters<typeof xeroPush>[2] = {}) =>
    xeroPush<Accounting.Bill, Xero.Invoice>(BillSyncer, "bill", options);

  it.each(["Paid", "Partially Paid"] as const)(
    "refuses to push a %s bill again",
    async (status) => {
      const { map } = billPush({ linked: { "bill:pi_1": "xero-bill-1" } });
      await expect(map(bill({ status }))).rejects.toMatchObject(
        warning("DOC_HAS_PAYMENTS")
      );
    }
  );

  it("skips a Draft bill", () => {
    expect(
      billPush().syncer.shouldSync({
        direction: "push",
        localEntity: bill({ status: "Draft" }),
        isFirstSync: true,
        entityId: "pi_1"
      })
    ).toEqual(expect.any(String));
  });

  // The batch request's precision is XeroProvider.upsertInvoiceDocuments' (provider.test.ts).
  it("opts into supported unit precision at the actual bill transport", async () => {
    const { syncer, requests } = billPush({
      request: () => ({ Invoices: [{ InvoiceID: "remote" }] })
    });
    const payload = {
      Type: "ACCPAY",
      InvoiceNumber: "AP000001",
      LineItems: [{ LineAmount: 10, AccountCode: "2125", TaxType: "NONE" }]
    };
    await syncer.upsertRemote(payload, "pi_1");
    expect(
      requests.filter(({ method }) => method === "POST").map(({ path }) => path)
    ).toEqual(["/Invoices?unitdp=4"]);
  });
});

it("refuses unsupported Xero bill monetary precision without changing principal", () => {
  expect(() =>
    buildXeroBillLineItems({
      bill: bill(),
      lines: untaxed([
        {
          id: "cost",
          accountId: "acct_grir",
          amount: 1.001,
          description: "Subcent cost"
        }
      ]),
      accountCodesById: CODES
    })
  ).toThrow(/Xero.*precision|Xero.*decimal/i);
});
/**
 * Recoverable purchase tax. The posting books recoverable tax to Tax Paid and
 * folds the non-recoverable share into cost, so a cost leg is the net plus
 * the non-recoverable tax. Xero takes one rate per line: the recoverable net
 * (the code's recoverable tax from the ledger, over its rate) goes at the
 * mapped rate with that tax, the rest of the leg at NONE on the same account.
 */
describe("buildXeroBillLineItems (recoverable tax)", () => {
  it("keeps the tax-neutral replay when the bill has no Tax Paid leg", () => {
    // 0% recoverable: all £200 of tax is in the cost leg.
    const plan = planBillTaxLines(
      {
        lines: [taxedLeg("jl-1", 1200)],
        taxLedger: [recoverable("tc_uk20", 0)],
        exchangeRate: 1,
        documentTotal: 1200,
        decimalPlaces: 2
      },
      { id: "pi_1", label: "bill AP000001" }
    );
    expect(plan.sendsTax).toBe(false);
    expect(
      buildXeroBillLineItems({
        bill: bill(),
        lines: plan.lines,
        accountCodesById: CODES
      })
    ).toEqual([
      {
        Description: "GR/IR Clearing",
        LineAmount: 1200,
        AccountCode: "2125",
        TaxType: "NONE"
      }
    ]);
  });

  it("sends a fully recoverable line as its net at the mapped rate with the tax", () => {
    const lines = xeroBillLines(
      [taxedLeg("jl-1", 1000), taxPaidLeg("jl-2", 200)],
      1200,
      [recoverable("tc_uk20", 200)]
    );
    expect(lines).toEqual([
      {
        Description: "GR/IR Clearing",
        LineAmount: 1000,
        AccountCode: "2125",
        TaxType: "INPUT2",
        TaxAmount: 200
      }
    ]);
  });

  it("splits a 50% recoverable line into the recoverable part and the rest at NONE", () => {
    // £1,000 net at 20%, half recoverable: cost £1,100, Tax Paid £100.
    const lines = xeroBillLines(
      [taxedLeg("jl-1", 1100), taxPaidLeg("jl-2", 100)],
      1200,
      [recoverable("tc_uk20", 100)]
    );
    expect(
      lines.map((line) => [
        line.AccountCode,
        line.LineAmount,
        line.TaxType,
        line.TaxAmount
      ])
    ).toEqual([
      ["2125", 500, "INPUT2", 100],
      ["2125", 600, "NONE", undefined]
    ]);
  });

  it("refuses an unmapped tax code with the UNMAPPED_TAX_CODES Warning", () => {
    expect(() =>
      xeroBillLines(
        [
          {
            ...taxedLeg("jl-1", 1000),
            tax: { taxCodeId: "tc_other", taxPercent: 0.2 }
          },
          taxPaidLeg("jl-2", 200)
        ],
        1200,
        [recoverable("tc_other", 200)]
      )
    ).toThrow(
      expect.objectContaining({
        failure: expect.objectContaining({
          errorCode: "UNMAPPED_TAX_CODES",
          warning: true
        })
      })
    );
  });
});

describe("buildXeroBillLineItems (zero-rated and non-recoverable lines)", () => {
  /** "UK Zero Rated" mapped to ZERORATEDINPUT for purchases. */
  const context: XeroTaxContext = {
    ...TAX_CONTEXT,
    mappings: buildTaxCodeMappingLookup([
      ...TAX_CONTEXT.mappings.values(),
      {
        taxCodeId: "tc_uk0",
        direction: "purchase",
        externalId: "ZERORATEDINPUT",
        externalName: "Zero Rated Expenses",
        externalRate: 0
      }
    ]),
    options: toXeroTaxRateOptions([
      ...XERO_TAX_RATES,
      {
        TaxType: "ZERORATEDINPUT",
        Name: "Zero Rated Expenses",
        EffectiveRate: 0,
        CanApplyToRevenue: false,
        CanApplyToExpenses: true
      }
    ])
  };
  const zeroRatedLeg = (id: string, amount: number): CostingLine => ({
    id,
    accountId: "acct_ppv",
    amount,
    description: "Books",
    tax: { taxCodeId: "tc_uk0", taxPercent: 0 }
  });
  const lines = (costingLines: CostingLine[], documentTotal: number) =>
    xeroBillLines(costingLines, documentTotal, [], context);

  it("sends a zero-rated line at its mapped rate with TaxAmount 0, so Xero counts its net", () => {
    expect(lines([zeroRatedLeg("jl-1", 300)], 300)).toEqual([
      {
        Description: "Books",
        LineAmount: 300,
        AccountCode: "5210",
        TaxType: "ZERORATEDINPUT",
        TaxAmount: 0
      }
    ]);
  });

  it("keeps a taxed, non-recoverable line at NONE beside a zero-rated one", () => {
    const result = lines(
      [taxedLeg("jl-1", 1200), zeroRatedLeg("jl-2", 300)],
      1500
    );
    expect(
      result.map((line) => [line.LineAmount, line.TaxType, line.TaxAmount])
    ).toEqual([
      [1200, "NONE", undefined],
      [300, "ZERORATEDINPUT", 0]
    ]);
  });

  it("refuses an unmapped zero-rated code with the UNMAPPED_TAX_CODES Warning", () => {
    expect(() =>
      lines(
        [
          {
            ...zeroRatedLeg("jl-1", 300),
            tax: { taxCodeId: "tc_exempt", taxPercent: 0 }
          }
        ],
        300
      )
    ).toThrow(
      expect.objectContaining({
        failure: expect.objectContaining({
          errorCode: "UNMAPPED_TAX_CODES",
          warning: true
        })
      })
    );
  });

  it("keeps a bill with no code and no recoverable tax tax-neutral", () => {
    const plan = planBillTaxLines(
      {
        lines: [
          {
            ...taxedLeg("jl-1", 1100),
            tax: { taxCodeId: null, taxPercent: 0.1 }
          },
          { ...taxedLeg("jl-2", 50, "acct_ppv"), tax: null }
        ],
        exchangeRate: 1,
        documentTotal: 1150,
        decimalPlaces: 2
      },
      { id: "pi_1", label: "bill AP000001" }
    );
    expect(plan.sendsTax).toBe(false);
    expect(plan.lines.every((line) => line.tax === null)).toBe(true);
  });
});

describe("buildXeroBillLineItems (no-tax-code fallback)", () => {
  const context: XeroTaxContext = {
    ...TAX_CONTEXT,
    noTaxCodeFallback: new Set(["purchase"]),
    mappings: buildTaxCodeMappingLookup([
      {
        taxCodeId: NO_TAX_CODE_MAPPING_ID,
        direction: "purchase",
        externalId: "EXEMPTINPUT",
        externalName: "Exempt Expenses",
        externalRate: 0
      }
    ]),
    options: toXeroTaxRateOptions([
      ...XERO_TAX_RATES,
      {
        TaxType: "EXEMPTINPUT",
        Name: "Exempt Expenses",
        EffectiveRate: 0,
        CanApplyToRevenue: false,
        CanApplyToExpenses: true
      }
    ])
  };
  const exemptLeg: CostingLine = {
    id: "jl-1",
    accountId: "acct_ppv",
    amount: 120,
    description: "Exempt service",
    tax: { taxCodeId: null, taxPercent: 0 }
  };

  it("sends an untaxed code-less leg at the fallback rate with TaxAmount 0", () => {
    const lines = buildXeroBillLineItems({
      bill: bill(),
      lines: untaxed([exemptLeg]),
      accountCodesById: CODES,
      tax: { context, decimalPlaces: 2 },
      noTaxCodeFallback: true
    });
    expect(lines.map((l) => [l.LineAmount, l.TaxType, l.TaxAmount])).toEqual([
      [120, "EXEMPTINPUT", 0]
    ]);
  });

  it("keeps NONE on that leg when the bill does not send the fallback", () => {
    const lines = buildXeroBillLineItems({
      bill: bill(),
      lines: untaxed([exemptLeg]),
      accountCodesById: CODES
    });
    expect(lines.map((l) => [l.TaxType, l.TaxAmount])).toEqual([
      ["NONE", undefined]
    ]);
  });

  // £1,000 at 20% plus £50 of untaxed header freight in the cost leg.
  const freightLines = (recoverableAmount: number, costLeg: number) =>
    planBillTaxLines(
      {
        lines: [
          taxedLeg("jl-1", costLeg),
          taxPaidLeg("jl-2", recoverableAmount)
        ],
        taxLedger: [
          {
            documentLineId: "pil-1",
            taxCodeId: "tc_uk20",
            taxCodeComponentId: null,
            taxPercent: 0.2,
            taxableAmount: 1000,
            taxAmount: 200,
            recoverableAmount
          }
        ],
        exchangeRate: 1,
        documentTotal: costLeg + recoverableAmount,
        decimalPlaces: 2
      },
      { id: "pi_1", label: "bill AP000001" }
    ).lines;
  const withCode: XeroTaxContext = {
    ...context,
    mappings: new Map([...TAX_CONTEXT.mappings, ...context.mappings])
  };
  const freightSummary = (fallback: boolean, lines: BillTaxLine[]) =>
    buildXeroBillLineItems({
      bill: bill(),
      lines,
      accountCodesById: CODES,
      tax: { context: withCode, decimalPlaces: 2 },
      noTaxCodeFallback: fallback
    }).map((l) => [l.LineAmount, l.TaxType, l.TaxAmount]);

  it("sends a fully recoverable bill's untaxed freight at the fallback rate, like sales shipping", () => {
    expect(freightSummary(true, freightLines(200, 1050))).toEqual([
      [1000, "INPUT2", 200],
      [50, "EXEMPTINPUT", 0]
    ]);
    expect(freightSummary(false, freightLines(200, 1050))).toEqual([
      [1000, "INPUT2", 200],
      [50, "NONE", undefined]
    ]);
  });

  it("keeps the rest of a partly recoverable leg at NONE: it holds tax in cost", () => {
    expect(freightSummary(true, freightLines(100, 1150))).toEqual([
      [500, "INPUT2", 100],
      [650, "NONE", undefined]
    ]);
  });
});

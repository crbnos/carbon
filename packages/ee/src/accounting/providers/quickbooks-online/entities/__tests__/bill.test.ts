// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import type {
  BillTaxLedgerRow,
  CostingLine
} from "../../../../core/document-costing";
import { fakeDatabase } from "../../../../core/fake-database-test-fixture";
import { JournalEntrySyncError } from "../../../../core/posting";
import { buildTaxCodeMappingLookup } from "../../../../core/tax-mapping";
import type { Accounting } from "../../../../core/types";
import type { Qbo } from "../../models";
import {
  buildQboBillHeader,
  deriveCarbonBillStatus,
  QboBillSyncer
} from "../bill";
import { buildQboBillLines, buildQboBillPayloadLines } from "../bill-lines";
import type { QboInvoiceTaxCatalog } from "../invoice-tax";
import { buildQboExpenseLines, type QboExpenseLineInput } from "../shared";

const ACCOUNT_REFS: ReadonlyMap<string, Qbo.Ref> = new Map([
  ["acc-freight", { value: "91", name: "Freight & Delivery" }]
]);

const itemLine: QboExpenseLineInput = {
  itemId: "item-1",
  accountId: null,
  description: "Widget Bracket",
  quantity: 10,
  unitPrice: 4.255,
  totalAmount: 42.555
};

const accountLine: QboExpenseLineInput = {
  itemId: null,
  accountId: "acc-freight",
  description: "Inbound freight",
  quantity: 1,
  unitPrice: 25,
  totalAmount: 25
};

describe("buildQboExpenseLines (bill mapping fixture)", () => {
  it("maps item lines to ItemBasedExpenseLineDetail and account lines to AccountBasedExpenseLineDetail", () => {
    const lines = buildQboExpenseLines({
      lines: [itemLine, accountLine],
      itemRemoteIds: new Map([["item-1", "77"]]),
      accountRefsById: ACCOUNT_REFS,
      documentLabel: "bill PI-000042"
    });

    expect(lines).toEqual([
      {
        Description: "Widget Bracket",
        Amount: 42.56,
        DetailType: "ItemBasedExpenseLineDetail",
        ItemBasedExpenseLineDetail: {
          ItemRef: { value: "77" },
          Qty: 10,
          UnitPrice: 4.255
        }
      },
      {
        Description: "Inbound freight",
        Amount: 25,
        DetailType: "AccountBasedExpenseLineDetail",
        AccountBasedExpenseLineDetail: {
          AccountRef: { value: "91", name: "Freight & Delivery" }
        }
      }
    ]);
  });

  it("throws a plain error (Failed, not Warning) for a non-item line with an unmapped account", () => {
    expect(() =>
      buildQboExpenseLines({
        lines: [accountLine],
        itemRemoteIds: new Map(),
        accountRefsById: new Map(),
        documentLabel: "bill PI-000042"
      })
    ).toThrow(/account acc-freight has no QuickBooks Online account mapping/);
  });

  it("throws for a line with neither an item nor an account", () => {
    expect(() =>
      buildQboExpenseLines({
        lines: [{ ...accountLine, accountId: null }],
        itemRemoteIds: new Map(),
        accountRefsById: ACCOUNT_REFS,
        documentLabel: "bill PI-000042"
      })
    ).toThrow(/neither an item nor a G\/L account/);
  });

  it("throws for an item line whose item was not synced first", () => {
    expect(() =>
      buildQboExpenseLines({
        lines: [itemLine],
        itemRemoteIds: new Map(),
        accountRefsById: ACCOUNT_REFS,
        documentLabel: "bill PI-000042"
      })
    ).toThrow(/item item-1 has not been synced/);
  });
});

const BILL_ACCOUNT_REFS: ReadonlyMap<string, Qbo.Ref> = new Map([
  ["acc-grir", { value: "2125", name: "GR/IR Clearing" }],
  ["acc-ppv", { value: "5210", name: "Purchase Price Variance" }]
]);

const billFixture = (
  overrides: Partial<Accounting.Bill> = {}
): Accounting.Bill =>
  ({
    id: "pi_1",
    companyId: "company-1",
    invoiceId: "AP000001",
    supplierId: "sup_1",
    supplierExternalId: "vendor-99",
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

describe("buildQboBillLines (account-costed journal replay)", () => {
  it("warns (UNMAPPED_ACCOUNTS, retryable) on an unmapped account", () => {
    try {
      buildQboBillLines({
        bill: billFixture(),
        costingLines: [
          {
            id: "jl-1",
            accountId: "acc-grir",
            amount: 300,
            description: "GR/IR"
          }
        ],
        accountRefsById: new Map()
      });
      expect.unreachable("should have thrown");
    } catch (error) {
      const failure = (error as JournalEntrySyncError).failure;
      expect(failure.errorCode).toBe("UNMAPPED_ACCOUNTS");
      expect(failure.warning).toBe(true);
      expect(failure.metadata?.unmappedAccountIds).toEqual(["acc-grir"]);
    }
  });

  it("warns when the bill has no posted journal", () => {
    expect(() =>
      buildQboBillLines({
        bill: billFixture(),
        costingLines: [],
        accountRefsById: BILL_ACCOUNT_REFS
      })
    ).toThrowError(JournalEntrySyncError);
  });
});

describe("buildQboBillHeader", () => {
  const header = (
    costing: Partial<Parameters<typeof buildQboBillHeader>[0]["costing"]>,
    bill: Partial<Accounting.Bill> = {}
  ) =>
    buildQboBillHeader({
      local: billFixture(bill),
      costing: {
        currencyCode: "USD",
        exchangeRate: 1,
        baseCurrencyCode: "USD",
        ...costing
      },
      vendorRemoteId: "vendor-99"
    });

  it("sends no currency on a base-currency bill", () => {
    expect(header({})).toEqual({
      DocNumber: "AP000001",
      PrivateNote: undefined,
      TxnDate: "2026-08-04",
      DueDate: "2026-09-03",
      VendorRef: { value: "vendor-99" }
    });
  });

  it("pins the currency and the reciprocal rate on a foreign bill", () => {
    expect(header({ currencyCode: "EUR", exchangeRate: 0.8 })).toMatchObject({
      CurrencyRef: { value: "EUR" },
      ExchangeRate: 1.25
    });
  });

  it("keeps the bill's own due date and the supplier's reference", () => {
    expect(
      header({}, { dateDue: "2026-08-20", supplierReference: "S-7" })
    ).toMatchObject({ DueDate: "2026-08-20", PrivateNote: "Ref S-7" });
  });
});

describe("deriveCarbonBillStatus (pull status from Balance/TotalAmt/DueDate)", () => {
  const now = new Date("2026-07-09T00:00:00.000Z");

  it("derives Paid / Partially Paid / Overdue / Open", () => {
    expect(
      deriveCarbonBillStatus({
        totalAmt: 100,
        balance: 0,
        dueDate: "2026-07-01",
        now
      })
    ).toBe("Paid");
    expect(
      deriveCarbonBillStatus({
        totalAmt: 100,
        balance: 40,
        dueDate: "2026-08-01",
        now
      })
    ).toBe("Partially Paid");
    expect(
      deriveCarbonBillStatus({
        totalAmt: 100,
        balance: 100,
        dueDate: "2026-07-01",
        now
      })
    ).toBe("Overdue");
    expect(
      deriveCarbonBillStatus({
        totalAmt: 100,
        balance: 100,
        dueDate: "2026-08-01",
        now
      })
    ).toBe("Open");
  });

  it("returns undefined when QBO reports no balance", () => {
    expect(
      deriveCarbonBillStatus({
        totalAmt: 100,
        balance: undefined,
        dueDate: undefined,
        now
      })
    ).toBeUndefined();
  });
});

/** The inbound half over stored rows; `write` runs both steps of a pull. */
function inbound(seed: Parameters<typeof fakeDatabase>[0] = {}) {
  const db = fakeDatabase({
    company: [
      { id: "company-1", baseCurrencyCode: "USD", companyGroupId: "group-1" }
    ],
    ...seed
  });
  const syncer = new QboBillSyncer({
    database: db.database,
    companyId: "company-1",
    provider: { id: "quickbooks" } as never,
    config: { enabled: true, direction: "two-way", owner: "accounting" },
    entityType: "bill"
  }) as unknown as {
    mapToLocal(remote: Qbo.Bill): Promise<Partial<Accounting.Bill>>;
    upsertLocal(
      tx: unknown,
      data: Partial<Accounting.Bill>,
      remoteId: string
    ): Promise<string>;
  };
  return {
    db,
    read: (remote: Qbo.Bill) => syncer.mapToLocal(remote),
    write: async (remote: Qbo.Bill) =>
      syncer.upsertLocal(
        db.database,
        await syncer.mapToLocal(remote),
        remote.Id
      )
  };
}

const remoteBill: Qbo.Bill = {
  Id: "qb-1",
  SyncToken: "0",
  VendorRef: { value: "vendor-99" },
  CurrencyRef: { value: "EUR" },
  ExchangeRate: 1.25,
  TotalAmt: 80,
  Balance: 80,
  TxnDate: "2026-09-07",
  Line: [
    {
      Amount: 80,
      DetailType: "AccountBasedExpenseLineDetail",
      AccountBasedExpenseLineDetail: { AccountRef: { value: "2125" } }
    }
  ]
};

describe("QBO inbound bill", () => {
  it("stores the reciprocal rate and document amounts on its own company's bill", async () => {
    const own = { integration: "quickbooks", companyId: "company-1" };
    const bill = { createdBy: "user-1", exchangeRate: 1, status: "Draft" };
    const { db, write } = inbound({
      externalIntegrationMapping: [
        { ...own, entityType: "bill", entityId: "pi_1", externalId: "qb-1" },
        {
          ...own,
          entityType: "vendor",
          entityId: "sup-1",
          externalId: "vendor-99"
        },
        {
          ...own,
          entityType: "account",
          entityId: "acc-grir",
          externalId: "2125"
        },
        {
          ...own,
          companyId: "company-2",
          entityType: "account",
          entityId: "other-account",
          externalId: "2125"
        }
      ],
      purchaseInvoice: [
        { ...bill, id: "pi_1", companyId: "company-1" },
        { ...bill, id: "pi_1", companyId: "company-2" }
      ]
    });

    expect(await write(remoteBill)).toBe("pi_1");

    expect(db.rows("purchaseInvoice")).toMatchObject([
      {
        companyId: "company-1",
        supplierId: "sup-1",
        currencyCode: "EUR",
        exchangeRate: 0.8,
        totalAmount: 100
      },
      { ...bill, companyId: "company-2" }
    ]);
    const lines = db.rows("purchaseInvoiceLine");
    expect(lines).toMatchObject([
      {
        invoiceId: "pi_1",
        companyId: "company-1",
        accountId: "acc-grir",
        supplierUnitPrice: 80,
        supplierTaxAmount: 0,
        exchangeRate: 0.8
      }
    ]);
    // Postgres generates these from the supplier amounts.
    for (const column of ["unitPrice", "totalAmount", "supplierExtendedPrice"])
      expect(lines[0]).not.toHaveProperty(column);
  });
});

describe("buildQboBillPayloadLines (recoverable purchase tax)", () => {
  const purchaseCode = (
    Id: string,
    Name: string,
    rateId: string
  ): Qbo.TaxCode => ({
    Id,
    Name,
    Active: true,
    PurchaseTaxRateList: { TaxRateDetail: [{ TaxRateRef: { value: rateId } }] }
  });
  const catalog = (country: string): QboInvoiceTaxCatalog => ({
    country,
    taxCodes: [
      purchaseCode("20S", "20.0% S", "r20p"),
      purchaseCode("5R", "5.0% R", "r5p"),
      purchaseCode("12P", "GST/PST 12%", "r12p"),
      purchaseCode("EX", "Exempt", "r0ex"),
      purchaseCode("NOVAT", "No VAT", "r0n")
    ],
    taxRates: [
      { Id: "r20p", RateValue: 20 },
      { Id: "r5p", RateValue: 5 },
      { Id: "r12p", RateValue: 12 },
      { Id: "r0ex", RateValue: 0 },
      { Id: "r0n", RateValue: 0 }
    ]
  });
  const mapped = (taxCodeId: string, externalId: string, rate: number) => ({
    taxCodeId,
    direction: "purchase" as const,
    externalId,
    externalName: externalId,
    externalRate: rate
  });
  const mappings = buildTaxCodeMappingLookup([
    mapped("tc_std", "20S", 0.2),
    mapped("tc_red", "5R", 0.05),
    mapped("tc_bc", "12P", 0.12)
  ]);
  const accountRefs = new Map<string, Qbo.Ref>([
    ...BILL_ACCOUNT_REFS,
    ["acc-taxpaid", { value: "2201", name: "VAT Paid" }],
    ["acc-rc", { value: "2202", name: "Reverse Charge VAT" }]
  ]);
  type Costing = Parameters<typeof buildQboBillPayloadLines>[0]["costing"];
  const leg = (
    id: string,
    accountId: string,
    amount: number,
    tax: CostingLine["tax"]
  ): CostingLine => ({
    id,
    accountId,
    amount,
    description: accountId === "acc-grir" ? "GR/IR Clearing" : "Freight",
    tax
  });
  const std = { taxCodeId: "tc_std", taxPercent: 0.2 };
  const taxPaid = (id: string, amount: number): CostingLine => ({
    id,
    accountId: "acc-taxpaid",
    amount,
    description: "Tax Paid",
    taxLeg: true,
    tax: null
  });
  const ledger = (
    taxCodeId: string,
    taxPercent: number,
    taxAmount: number,
    recoverableAmount: number,
    taxableAmount = taxPercent === 0 ? 0 : taxAmount / taxPercent
  ): BillTaxLedgerRow => ({
    documentLineId: "pil-1",
    taxCodeId,
    taxCodeComponentId: null,
    taxPercent,
    taxableAmount,
    taxAmount,
    recoverableAmount
  });
  const costing = (
    lines: CostingLine[],
    taxLedger: BillTaxLedgerRow[],
    documentTotal: number
  ): Costing => ({
    exchangeRate: 1,
    documentTotal,
    decimalPlaces: 2,
    lines,
    taxLedger
  });
  const gb = (value: Costing) =>
    buildQboBillPayloadLines({
      bill: billFixture({ currencyCode: "GBP" }),
      costing: value,
      accountRefsById: accountRefs,
      tax: { catalog: catalog("GB"), mappings }
    });
  const total = (payload: ReturnType<typeof gb>) =>
    payload.Line.reduce((sum, line) => sum + line.Amount, 0) +
    (payload.TxnTaxDetail?.TotalTax ?? 0);

  // £1,000 at 20%, all recoverable, plus £50 of untaxed header freight in the
  // cost leg: cost 1,050, Tax Paid 200.
  const freightBill = () =>
    costing(
      [leg("jl-1", "acc-grir", 1050, std), taxPaid("jl-2", 200)],
      [ledger("tc_std", 0.2, 200, 200)],
      1250
    );

  it("sends a GB bill with header freight: the net at the mapped code, the freight non-taxable", () => {
    const payload = gb(freightBill());
    expect(payload.GlobalTaxCalculation).toBe("TaxExcluded");
    expect(payload.Line).toEqual([
      {
        Amount: 1000,
        Description: "GR/IR Clearing",
        DetailType: "AccountBasedExpenseLineDetail",
        AccountBasedExpenseLineDetail: {
          AccountRef: { value: "2125", name: "GR/IR Clearing" },
          TaxCodeRef: { value: "20S" }
        }
      },
      {
        Amount: 50,
        Description: "GR/IR Clearing",
        DetailType: "AccountBasedExpenseLineDetail",
        AccountBasedExpenseLineDetail: {
          AccountRef: { value: "2125", name: "GR/IR Clearing" },
          TaxCodeRef: { value: "NOVAT" }
        }
      }
    ]);
    expect(payload.TxnTaxDetail).toEqual({
      TotalTax: 200,
      TaxLine: [
        {
          Amount: 200,
          DetailType: "TaxLineDetail",
          TaxLineDetail: {
            TaxRateRef: { value: "r20p" },
            NetAmountTaxable: 1000,
            PercentBased: true,
            TaxPercent: 20
          }
        }
      ]
    });
    // The Tax Paid leg is not a line: QuickBooks books it from the codes, and
    // the bill total is unchanged.
    expect(total(payload)).toBe(1250);
  });

  it("sends a reverse-charge bill tax-neutral: every leg an account line, no tax fields", () => {
    // £1,000 from an EU supplier at a 20% reverse charge, all recoverable:
    // Dr Tax Paid 200, Cr Reverse Charge Tax 200, AP stays at the net.
    const reverseCharge = costing(
      [
        leg("jl-1", "acc-grir", 1000, std),
        taxPaid("jl-2", 200),
        {
          id: "jl-3",
          accountId: "acc-rc",
          amount: -200,
          description: "Reverse Charge Tax",
          reverseChargeLeg: true,
          tax: null
        }
      ],
      [ledger("tc_std", 0.2, 200, 200)],
      1000
    );
    const neutral = {
      Line: buildQboBillLines({
        bill: billFixture(),
        costingLines: reverseCharge.lines,
        accountRefsById: accountRefs
      })
    };
    expect(gb(reverseCharge)).toEqual(neutral);
    expect(
      buildQboBillPayloadLines({
        bill: billFixture(),
        costing: reverseCharge,
        accountRefsById: accountRefs,
        tax: null
      })
    ).toEqual(neutral);
    expect(neutral.Line.map((line) => line.Amount)).toEqual([1000, 200, -200]);
  });
});

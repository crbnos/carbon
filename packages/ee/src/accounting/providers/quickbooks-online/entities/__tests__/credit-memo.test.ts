// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { JournalEntrySyncError } from "../../../../core/posting";
import { buildTaxCodeMappingLookup } from "../../../../core/tax-mapping";
import type { Qbo } from "../../models";
import {
  buildQboCreditMemoApplicationPayload,
  buildQboCreditMemoPayload,
  buildQboCreditReasonItemName,
  QBO_MEMO_INCREASER_SKIP_REASON,
  qboCreditMemoSkipReason,
  qboMemoApplicationAmount,
  resolveQboCreditMemoTax
} from "../credit-memo";
import type { QboInvoiceTaxCatalog } from "../invoice-tax";
import type { QboMemoSettlementRow, QboMemoSource } from "../memo-source";
import {
  buildQboVendorCreditApplicationPayload,
  buildQboVendorCreditPayload,
  qboVendorCreditSkipReason,
  resolveQboVendorCreditTax
} from "../vendor-credit";

const REASON_ACCOUNT_REF: Qbo.Ref = { value: "84", name: "Sales Returns" };

function memo(overrides: Partial<QboMemoSource> = {}): QboMemoSource {
  return {
    id: "memo_1",
    memoId: "CM-000042",
    direction: "Credit",
    status: "Posted",
    customerId: "cust_1",
    supplierId: null,
    memoDate: "2026-09-20",
    postingDate: "2026-09-21",
    currencyCode: "USD",
    exchangeRate: 1,
    amount: 250,
    taxAmount: 0,
    taxCodeId: null,
    decimalPlaces: 2,
    reasonAccount: "acc_returns",
    reference: null,
    notes: "Short shipment on SO-000019",
    updatedAt: "2026-09-21T10:00:00.000Z",
    settlements: [],
    ...overrides
  };
}

describe("buildQboCreditMemoPayload", () => {
  it("emits ONE SalesItemLineDetail line carrying an ItemRef and a non-zero Amount", () => {
    const payload = buildQboCreditMemoPayload({
      memo: memo(),
      customerRef: { value: "17" },
      reasonItemRef: { value: "901" },
      baseCurrencyCode: "USD"
    });

    expect(payload.CustomerRef).toEqual({ value: "17" });
    expect(payload.DocNumber).toBe("CM-000042");
    // The posting date is the GL date Carbon booked.
    expect(payload.TxnDate).toBe("2026-09-21");
    expect(payload.Line).toEqual([
      {
        Amount: 250,
        Description: "Short shipment on SO-000019",
        DetailType: "SalesItemLineDetail",
        SalesItemLineDetail: {
          ItemRef: { value: "901" },
          Qty: 1,
          UnitPrice: 250
        }
      }
    ]);

    // The trap this whole design exists for: an item-less line has its Amount
    // SILENTLY ignored by QBO, so the ItemRef must always be present and the
    // Amount must never be zero.
    const line = payload.Line[0]!;
    expect(line.SalesItemLineDetail?.ItemRef).toEqual({ value: "901" });
    expect(line.Amount).toBeGreaterThan(0);

    // Base currency: no FX fields at all.
    expect(payload.CurrencyRef).toBeUndefined();
    expect(payload.ExchangeRate).toBeUndefined();
  });
});

/**
 * The invariant behind `qboMemoCurrencyFields`: the APPLICATION carries exactly
 * the FX fields its own DOCUMENT carries. If the two ever diverge, QBO values
 * the application at a different rate than the credit it applies, the credit's
 * home-currency balance does not close, and the difference lands in FX
 * gain/loss.
 */
describe("the application's FX fields match its document's, both sides", () => {
  const foreign = { currencyCode: "EUR", exchangeRate: 0.8 };

  it.each([
    ["foreign", foreign, { CurrencyRef: { value: "EUR" }, ExchangeRate: 1.25 }],
    ["base", {}, undefined]
  ] as const)("agrees on an AR %s memo", (_label, override, expected) => {
    const source = memo({ ...override, settlements: [settlement()] });
    const document = buildQboCreditMemoPayload({
      memo: source,
      customerRef: { value: "17" },
      reasonItemRef: { value: "901" },
      baseCurrencyCode: "USD"
    });
    const application = buildQboCreditMemoApplicationPayload({
      memo: source,
      settlement: source.settlements[0]!,
      customerRef: { value: "17" },
      invoiceRemoteId: "qbo-invoice-si_1",
      creditMemoRemoteId: "qbo-cm-1",
      baseCurrencyCode: "USD"
    });

    for (const payload of [document, application]) {
      if (expected) {
        expect(payload.CurrencyRef).toEqual(expected.CurrencyRef);
        expect(payload.ExchangeRate).toBeCloseTo(expected.ExchangeRate, 10);
      } else {
        expect(payload).not.toHaveProperty("CurrencyRef");
        expect(payload).not.toHaveProperty("ExchangeRate");
      }
    }
  });

  it.each([
    ["foreign", foreign, { CurrencyRef: { value: "EUR" }, ExchangeRate: 1.25 }],
    ["base", {}, undefined]
  ] as const)("agrees on an AP %s memo", (_label, override, expected) => {
    const source = supplierMemo({
      ...override,
      settlements: [supplierSettlement()]
    });
    const document = buildQboVendorCreditPayload({
      memo: source,
      vendorRef: { value: "55" },
      reasonAccountRef: REASON_ACCOUNT_REF,
      baseCurrencyCode: "USD"
    });
    const application = buildQboVendorCreditApplicationPayload({
      memo: source,
      settlement: source.settlements[0]!,
      vendorRef: { value: "55" },
      bankRef: { value: "60" },
      billRemoteId: "qbo-bill-pi_1",
      vendorCreditRemoteId: "qbo-vc-1",
      baseCurrencyCode: "USD"
    });

    for (const payload of [document, application]) {
      if (expected) {
        expect(payload.CurrencyRef).toEqual(expected.CurrencyRef);
        expect(payload.ExchangeRate).toBeCloseTo(expected.ExchangeRate, 10);
      } else {
        expect(payload).not.toHaveProperty("CurrencyRef");
        expect(payload).not.toHaveProperty("ExchangeRate");
      }
    }
  });
});

describe("buildQboCreditReasonItemName", () => {
  it("keeps the item name inside QBO's 100-character cap", () => {
    const name = buildQboCreditReasonItemName({
      accountNumber: "41100",
      accountName: "X".repeat(200),
      accountId: "acc_returns"
    });

    expect(name.length).toBeLessThanOrEqual(100);
    expect(name.endsWith(" (Carbon)")).toBe(true);
  });
});

describe("buildQboVendorCreditPayload", () => {
  it("codes the line to the reason ACCOUNT and sets APAccountRef explicitly", () => {
    const payload = buildQboVendorCreditPayload({
      memo: memo({
        id: "memo_2",
        memoId: "DM-000007",
        direction: "Debit",
        customerId: null,
        supplierId: "supp_1",
        notes: null,
        reference: "RMA-19"
      }),
      vendorRef: { value: "55" },
      reasonAccountRef: REASON_ACCOUNT_REF,
      apAccountRef: { value: "33", name: "Accounts Payable" },
      baseCurrencyCode: "USD"
    });

    expect(payload.VendorRef).toEqual({ value: "55" });
    expect(payload.APAccountRef).toEqual({
      value: "33",
      name: "Accounts Payable"
    });
    expect(payload.Line).toEqual([
      {
        Amount: 250,
        Description: "RMA-19",
        DetailType: "AccountBasedExpenseLineDetail",
        AccountBasedExpenseLineDetail: { AccountRef: REASON_ACCOUNT_REF }
      }
    ]);
    // No credit-reason item is involved on the AP side.
    expect(JSON.stringify(payload)).not.toContain("ItemRef");
  });
});

describe("the v1 increaser skip (canonical rule, shared by all providers)", () => {
  it("skips a customer + Debit memo with the v1-limitation reason", () => {
    const reason = qboCreditMemoSkipReason(memo({ direction: "Debit" }));

    expect(reason).toContain(QBO_MEMO_INCREASER_SKIP_REASON);
    expect(reason).toContain("CM-000042");
  });

  it("skips a supplier + Credit memo with the v1-limitation reason", () => {
    const reason = qboVendorCreditSkipReason(
      memo({
        memoId: "CM-000099",
        direction: "Credit",
        customerId: null,
        supplierId: "supp_1"
      })
    );

    expect(reason).toContain(QBO_MEMO_INCREASER_SKIP_REASON);
    expect(reason).toContain("CM-000099");
  });

  it("pushes the two reducer combos", () => {
    expect(qboCreditMemoSkipReason(memo())).toBeNull();
    expect(
      qboVendorCreditSkipReason(
        memo({ direction: "Debit", customerId: null, supplierId: "supp_1" })
      )
    ).toBeNull();
  });

  it("skips a memo that is not posted, and one of the wrong party", () => {
    expect(qboCreditMemoSkipReason(memo({ status: "Draft" }))).toContain(
      "only Posted memos push"
    );
    expect(
      qboCreditMemoSkipReason(
        memo({ customerId: null, supplierId: "supp_1", direction: "Debit" })
      )
    ).toContain("not a customer memo");
    expect(qboVendorCreditSkipReason(memo())).toContain("not a supplier memo");
  });
});

/**
 * A settlement, with the pair `.claude/rules/numeric-precision.md` cares about:
 * `sourceAmount` is the exact source-document principal (the MEMO's currency)
 * and `appliedAmount` is BASE currency. The two differ on every foreign memo.
 */
function settlement(
  overrides: Partial<QboMemoSettlementRow> = {}
): QboMemoSettlementRow {
  return {
    id: "st_1",
    sourceAmount: 100,
    appliedAmount: 100,
    appliedDate: "2026-09-22",
    targetSalesInvoiceId: "si_1",
    targetPurchaseInvoiceId: null,
    targetMemoId: null,
    discountAmount: 0,
    writeOffAmount: 0,
    sourceExchangeRate: 1,
    targetExchangeRate: 1,
    ...overrides
  };
}

/** A supplier-side memo whose settlement targets a purchase invoice. */
function supplierMemo(overrides: Partial<QboMemoSource> = {}): QboMemoSource {
  return memo({
    id: "memo_2",
    memoId: "DM-000007",
    direction: "Debit",
    customerId: null,
    supplierId: "supp_1",
    ...overrides
  });
}

function supplierSettlement(
  overrides: Partial<QboMemoSettlementRow> = {}
): QboMemoSettlementRow {
  return settlement({
    targetSalesInvoiceId: null,
    targetPurchaseInvoiceId: "pi_1",
    ...overrides
  });
}

describe("qboMemoApplicationAmount (document currency, never base)", () => {
  it("refuses a settlement with no source principal rather than sending the base amount", () => {
    try {
      qboMemoApplicationAmount(
        memo(),
        settlement({ sourceAmount: null, appliedAmount: 108.7 })
      );
      expect.unreachable("should have thrown");
    } catch (error) {
      expect(error).toBeInstanceOf(JournalEntrySyncError);
      const failure = (error as JournalEntrySyncError).failure;
      expect(failure.errorCode).toBe("UNSYNCED_DOCUMENT");
      expect(failure.warning).toBe(true);
    }
  });

  it("refuses a zero or negative principal", () => {
    expect(() =>
      qboMemoApplicationAmount(memo(), settlement({ sourceAmount: 0 }))
    ).toThrowError(JournalEntrySyncError);
  });
});

describe("the cross-currency application guard (parity with Xero)", () => {
  const crossCurrency = settlement({
    sourceExchangeRate: 0.92,
    targetExchangeRate: 0.88
  });

  it("skips a customer credit memo whose application crosses currencies", () => {
    const reason = qboCreditMemoSkipReason(
      memo({ settlements: [crossCurrency] })
    );
    expect(reason).toContain("cross-currency");
    expect(reason).toContain("st_1");
  });

  it("allows a same-rate foreign application", () => {
    expect(
      qboCreditMemoSkipReason(
        memo({
          currencyCode: "EUR",
          exchangeRate: 0.92,
          settlements: [
            settlement({ sourceExchangeRate: 0.92, targetExchangeRate: 0.92 })
          ]
        })
      )
    ).toBeNull();
  });
});

describe("buildQboCreditMemoApplicationPayload", () => {
  it("applies the DOCUMENT-currency principal of a foreign memo, not the base amount", () => {
    // EUR 100.00 at 0.92 EUR per USD of base: appliedAmount is 108.70 base.
    const source = memo({
      currencyCode: "EUR",
      exchangeRate: 0.92,
      amount: 100
    });
    const payload = buildQboCreditMemoApplicationPayload({
      memo: source,
      settlement: settlement({
        sourceAmount: 100,
        appliedAmount: 108.7,
        sourceExchangeRate: 0.92,
        targetExchangeRate: 0.92
      }),
      customerRef: { value: "17" },
      invoiceRemoteId: "qbo-invoice-si_1",
      creditMemoRemoteId: "qbo-cm-1",
      baseCurrencyCode: "USD"
    });

    expect(payload.Line.map((line) => line.Amount)).toEqual([100, 100]);
    expect(JSON.stringify(payload)).not.toContain("108.7");
    // One rate for the memo and its application, or QBO books an FX gain.
    expect(payload).toMatchObject({
      CurrencyRef: { value: "EUR" },
      ExchangeRate: 1 / 0.92
    });
  });
});

describe("memo tax (mapped codes)", () => {
  const code = (Id: string, Name: string, rateId?: string): Qbo.TaxCode => ({
    Id,
    Name,
    Active: true,
    ...(rateId
      ? {
          SalesTaxRateList: {
            TaxRateDetail: [{ TaxRateRef: { value: rateId } }]
          },
          PurchaseTaxRateList: {
            TaxRateDetail: [{ TaxRateRef: { value: rateId } }]
          }
        }
      : {})
  });
  const catalog = (country: string): QboInvoiceTaxCatalog => ({
    country,
    taxCodes: [code("20S", "20.0% S", "r20"), code("NOVAT", "No VAT", "r0")],
    taxRates: [
      { Id: "r20", RateValue: 20 },
      { Id: "r0", RateValue: 0 }
    ]
  });
  const mappings = buildTaxCodeMappingLookup(
    (["sales", "purchase"] as const).map((direction) => ({
      taxCodeId: "tc_std",
      direction,
      externalId: "20S",
      externalName: "20.0% S",
      externalRate: 0.2
    }))
  );
  const taxed = { amount: 1200, taxAmount: 200, taxCodeId: "tc_std" };

  it("sends a GB credit memo's line at net with its mapped code and the tax detail", () => {
    const source = memo({ ...taxed, currencyCode: "GBP" });
    const payload = buildQboCreditMemoPayload({
      memo: source,
      customerRef: { value: "17" },
      reasonItemRef: { value: "901" },
      baseCurrencyCode: "GBP",
      tax: resolveQboCreditMemoTax({
        memo: source,
        catalog: catalog("GB"),
        mappings
      })
    });
    expect(payload.GlobalTaxCalculation).toBe("TaxExcluded");
    expect(payload.Line[0]).toMatchObject({
      Amount: 1000,
      SalesItemLineDetail: {
        ItemRef: { value: "901" },
        Qty: 1,
        UnitPrice: 1000,
        TaxCodeRef: { value: "20S" }
      }
    });
    expect(payload.TxnTaxDetail).toEqual({
      TotalTax: 200,
      TaxLine: [
        {
          Amount: 200,
          DetailType: "TaxLineDetail",
          TaxLineDetail: {
            TaxRateRef: { value: "r20" },
            NetAmountTaxable: 1000,
            PercentBased: true,
            TaxPercent: 20
          }
        }
      ]
    });
  });

  it("sends a US credit memo with the TAX marker and the mapped transaction code", () => {
    const tax = resolveQboCreditMemoTax({
      memo: memo(taxed),
      catalog: catalog("US"),
      mappings
    });
    expect(tax.lineTaxCodeRef).toEqual({ value: "TAX" });
    expect(tax.txnTaxDetail?.TxnTaxCodeRef).toEqual({ value: "20S" });
    expect(tax.globalTaxCalculation).toBeUndefined();
  });

  it("splits a partly recoverable vendor credit like a bill line", () => {
    const source = supplierMemo({ ...taxed, currencyCode: "GBP" });
    const payload = buildQboVendorCreditPayload({
      memo: source,
      vendorRef: { value: "55" },
      reasonAccountRef: { value: "84" },
      baseCurrencyCode: "GBP",
      tax: resolveQboVendorCreditTax({
        memo: source,
        recoverableShare: 0.5,
        catalog: catalog("GB"),
        mappings
      })
    });
    expect(
      payload.Line.map((line) => [
        line.Amount,
        line.AccountBasedExpenseLineDetail?.AccountRef.value,
        line.AccountBasedExpenseLineDetail?.TaxCodeRef?.value
      ])
    ).toEqual([
      [500, "84", "20S"],
      [600, "84", "NOVAT"]
    ]);
    expect(payload.TxnTaxDetail?.TotalTax).toBe(100);
    expect(
      payload.Line.reduce((sum, line) => sum + line.Amount, 0) +
        payload.TxnTaxDetail!.TotalTax
    ).toBe(1200);
  });
});

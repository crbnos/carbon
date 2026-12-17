// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import type { JournalEntrySyncError } from "../../../../core/posting";
import { buildTaxCodeMappingLookup } from "../../../../core/tax-mapping";
import type { Xero } from "../../models";
import { toXeroTaxRateOptions } from "../../provider";
import { hasXeroMappedTax, type XeroTaxContext } from "../../tax";
import {
  buildXeroCreditNoteLineItems,
  type XeroMemoSource
} from "../credit-memo";

/**
 * Xero represents a Carbon memo as a credit note: an AccountCode-coded single
 * line (no item — Xero is the one provider that needs none), born AUTHORISED so
 * it is allocatable, with a Contact carrying ContactID ONLY.
 */

const memo = (overrides: Partial<XeroMemoSource> = {}): XeroMemoSource => ({
  id: "memo_1",
  memoId: "CM000001",
  direction: "Debit",
  status: "Posted",
  customerId: null,
  supplierId: "sup_1",
  memoDate: "2026-09-20",
  postingDate: "2026-09-21",
  currencyCode: "USD",
  exchangeRate: 1,
  amount: 250,
  taxCodeId: null,
  taxAmount: 0,
  reasonAccount: "acct_reason",
  reference: "RMA-9",
  notes: "Returned goods",
  updatedAt: "2026-09-21T00:00:00.000Z",
  applications: [],
  ...overrides
});

const XERO_TAX_RATES: Xero.TaxRate[] = [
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
  {
    TaxType: "ZERORATEDINPUT",
    Name: "Zero Rated Expenses",
    EffectiveRate: 0,
    CanApplyToRevenue: false,
    CanApplyToExpenses: true
  }
];

/** "UK Standard 20%" mapped both ways, "UK Zero Rated" for purchases. */
const TAX_CONTEXT: XeroTaxContext = {
  mappings: buildTaxCodeMappingLookup(
    (
      [
        ["tc_uk20", "sales", "OUTPUT2", 0.2],
        ["tc_uk20", "purchase", "INPUT2", 0.2],
        ["tc_uk0", "purchase", "ZERORATEDINPUT", 0]
      ] as const
    ).map(([taxCodeId, direction, externalId, externalRate]) => ({
      taxCodeId,
      direction,
      externalId,
      externalName: externalId,
      externalRate
    }))
  ),
  options: toXeroTaxRateOptions(XERO_TAX_RATES),
  catalogLoaded: true,
  reverseChargeCodeIds: new Set(),
  noTaxCodeFallback: new Set(),
  accountClassByCode: new Map()
};

/** The lines a memo goes out with, as the syncer builds them once it has read
 *  the memo's recoverable share (`loadMemoRecoverableShare`, tested in
 *  tests/integration/integrations/accounting-sync/xero-documents.ee.test.ts). */
const creditNoteLines = (
  local: XeroMemoSource,
  recoverableShare: number | null = null
) =>
  buildXeroCreditNoteLineItems({
    memo: local,
    accountCodesById: new Map([["acct_reason", "4400"]]),
    tax: {
      context: TAX_CONTEXT,
      direction: local.customerId ? "sales" : "purchase",
      decimalPlaces: 2,
      recoverableShare
    }
  });

describe("buildXeroCreditNoteLineItems (AccountCode-coded, no item)", () => {
  it("warns (UNMAPPED_ACCOUNTS) when the reason account has no Xero mapping", () => {
    try {
      buildXeroCreditNoteLineItems({
        memo: memo(),
        accountCodesById: new Map()
      });
      expect.unreachable("should have thrown");
    } catch (error) {
      const failure = (error as JournalEntrySyncError).failure;
      expect(failure.errorCode).toBe("UNMAPPED_ACCOUNTS");
      expect(failure.warning).toBe(true);
    }
  });
});

// Recovering a credit note an earlier attempt created is tested in
// tests/integration/integrations/accounting-sync/xero-documents.ee.test.ts.

/**
 * Memo tax (grill 5): `amount` is the gross; the line sends the net
 * (`amount − taxAmount`), the tax and the code's mapped rate — sales for a
 * customer memo, purchase for a supplier memo — so the credit note totals
 * the gross that hit AR or AP.
 */
describe("Xero credit notes with tax", () => {
  const taxed = (overrides: Partial<XeroMemoSource> = {}) =>
    memo({ amount: 1200, taxAmount: 200, taxCodeId: "tc_uk20", ...overrides });

  it("sends a taxed customer credit note's net, tax and mapped sales rate", () => {
    const lineItems = creditNoteLines(
      taxed({ direction: "Credit", customerId: "cus_1", supplierId: null })
    );
    expect(hasXeroMappedTax(lineItems)).toBe(true);
    expect(lineItems).toEqual([
      {
        Description: "Returned goods",
        Quantity: 1,
        UnitAmount: 1000,
        AccountCode: "4400",
        TaxType: "OUTPUT2",
        TaxAmount: 200
      }
    ]);
  });

  const lines = (lineItems: Xero.CreditNoteLineItem[]) =>
    lineItems.map((line) => [
      line.AccountCode,
      line.UnitAmount,
      line.TaxType,
      line.TaxAmount
    ]);

  it("splits a 50% recoverable supplier credit into the recoverable part and the rest at NONE", () => {
    // £1,000 net + £200 tax, half of it through Tax Paid: £500 at INPUT2
    // with £100, then £500 net + the £100 kept in cost at NONE.
    expect(lines(creditNoteLines(taxed(), 0.5))).toEqual([
      ["4400", 500, "INPUT2", 100],
      ["4400", 600, "NONE", undefined]
    ]);
  });

  it("sends a supplier credit with nothing recoverable as NONE for the gross", () => {
    const lineItems = creditNoteLines(taxed(), 0);
    expect(hasXeroMappedTax(lineItems)).toBe(false);
    expect(lines(lineItems)).toEqual([["4400", 1200, "NONE", undefined]]);
  });

  it("sends a codeless taxed supplier credit as NONE for the gross, without percent-matching", () => {
    const lineItems = creditNoteLines(taxed({ taxCodeId: null }), 0);
    expect(hasXeroMappedTax(lineItems)).toBe(false);
    expect(lines(lineItems)).toEqual([["4400", 1200, "NONE", undefined]]);
  });

  it("sends a zero-rated supplier credit at its mapped rate with TaxAmount 0", () => {
    const lineItems = creditNoteLines(
      memo({ taxCodeId: "tc_uk0", taxAmount: 0 })
    );
    expect(hasXeroMappedTax(lineItems)).toBe(true);
    expect(lineItems[0]).toMatchObject({
      UnitAmount: 250,
      TaxType: "ZERORATEDINPUT",
      TaxAmount: 0
    });
  });

  it("stops an unmapped code with the UNMAPPED_TAX_CODES Warning", () => {
    expect(() =>
      creditNoteLines(taxed({ taxCodeId: "tc_unmapped" }), 1)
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

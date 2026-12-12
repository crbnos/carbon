// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { JournalEntrySyncError } from "../../../../core/posting";
import { jsonResponse } from "../../../provider-test-fixture";
import type { Xero } from "../../models";
import {
  buildXeroCreditNoteLineItems,
  CreditMemoSyncer,
  type XeroCreditNoteWrite,
  type XeroMemoSource
} from "../credit-memo";
import { VendorCreditSyncer } from "../vendor-credit";
import { taxMapping, xeroPush } from "./xero-push-test-fixture";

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

/** "UK Standard 20%", mapped both ways. */
const TAX_MAPPINGS = [
  taxMapping("tc_uk20:sales", "OUTPUT2", 0.2),
  taxMapping("tc_uk20:purchase", "INPUT2", 0.2),
  taxMapping("tc_uk0:purchase", "ZERORATEDINPUT", 0)
];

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

/** A memo's tax-ledger row: £200 of tax, `recoverableAmount` of it to Tax Paid. */
const memoTaxRow = (recoverableAmount: number, row = {}) => ({
  companyId: "company-1",
  documentId: "memo_1",
  documentType: "Memo",
  source: "Purchase",
  taxAmount: 200,
  recoverableAmount,
  ...row
});

function memoPush(
  Syncer: typeof CreditMemoSyncer | typeof VendorCreditSyncer,
  taxLedger: ReturnType<typeof memoTaxRow>[] = [],
  options: Parameters<typeof xeroPush>[2] = {}
) {
  return xeroPush<XeroMemoSource, XeroCreditNoteWrite>(
    Syncer,
    Syncer === CreditMemoSyncer ? "creditMemo" : "supplierCredit",
    {
      accounts: { acct_reason: "4400" },
      taxMappings: TAX_MAPPINGS,
      linked: { "customer:cus_1": "contact-1", "vendor:sup_1": "contact-1" },
      taxRates: XERO_TAX_RATES,
      ...options,
      rows: {
        currency: [
          { code: "USD", companyGroupId: "group-2", decimalPlaces: null },
          { code: "USD", companyGroupId: "group-1", decimalPlaces: 2 }
        ],
        taxLedger: [
          ...taxLedger,
          memoTaxRow(7, { companyId: "company-2" }),
          memoTaxRow(7, { documentId: "memo_2" }),
          memoTaxRow(7, { documentType: "Purchase Invoice" }),
          memoTaxRow(7, { source: "Sales" })
        ]
      }
    }
  );
}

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

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

const requestOf = (index: number) => ({
  url: String(fetchMock.mock.calls[index]?.[0]),
  method: fetchMock.mock.calls[index]?.[1]?.method,
  body: JSON.parse(String(fetchMock.mock.calls[index]?.[1]?.body ?? "null")),
  headers: (fetchMock.mock.calls[index]?.[1]?.headers ?? {}) as Record<
    string,
    string
  >
});

describe("VendorCreditSyncer.upsertRemote (create once, never duplicate)", () => {
  const payload = (): XeroCreditNoteWrite =>
    ({
      Type: "ACCPAYCREDIT",
      CreditNoteNumber: "CM000001",
      Contact: { ContactID: "contact-1" },
      Date: "2026-09-21",
      Status: "AUTHORISED",
      CurrencyCode: "USD",
      LineItems: [
        {
          Description: "Returned goods",
          Quantity: 1,
          UnitAmount: 250,
          AccountCode: "4400",
          TaxType: "NONE"
        }
      ]
    }) as XeroCreditNoteWrite;

  function makeUnmappedSyncer() {
    const { syncer } = memoPush(VendorCreditSyncer);
    vi.stubGlobal("fetch", fetchMock);
    const patched = syncer as unknown as Record<string, any>;
    // No applications: this drives the create path only, so no allocation and
    // no mapping write is reached.
    patched.fetchLocal = async () => memo();
    return patched;
  }

  it("reads by CreditNoteNumber BEFORE creating — the create-succeeded-mapping-failed recovery", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ CreditNotes: [] }))
      .mockResolvedValueOnce(
        jsonResponse({ CreditNotes: [{ CreditNoteID: "cn-1" }] })
      );

    expect(await makeUnmappedSyncer().upsertRemote(payload(), "memo_1")).toBe(
      "cn-1"
    );

    expect(requestOf(0).method).toBe("GET");
    expect(requestOf(0).url).toContain("/CreditNotes?where=");
    expect(requestOf(0).url).toContain("CreditNoteNumber");
    expect(requestOf(1).method).toBe("POST");
  });
});

/**
 * Memo tax (grill 5): `amount` is the gross; the line sends the net
 * (`amount − taxAmount`), the tax and the code's mapped rate — sales for a
 * customer memo, purchase for a supplier memo — so the credit note totals
 * the gross that hit AR or AP.
 */
describe("Xero credit notes with tax", () => {
  const taxed = (overrides: Partial<XeroMemoSource> = {}) =>
    memo({ amount: 1200, taxAmount: 200, taxCodeId: "tc_uk20", ...overrides });

  it("sends a taxed customer credit note's net, tax and mapped sales rate", async () => {
    const payload = await memoPush(CreditMemoSyncer).map(
      taxed({ direction: "Credit", customerId: "cus_1", supplierId: null })
    );
    expect(payload.LineAmountTypes).toBe("Exclusive");
    expect(payload.LineItems).toEqual([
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

  const lines = (payload: XeroCreditNoteWrite) =>
    payload.LineItems.map((line) => [
      line.AccountCode,
      line.UnitAmount,
      line.TaxType,
      line.TaxAmount
    ]);

  it("splits a 50% recoverable supplier credit into the recoverable part and the rest at NONE", async () => {
    // £1,000 net + £200 tax, half of it through Tax Paid: £500 at INPUT2
    // with £100, then £500 net + the £100 kept in cost at NONE.
    const payload = await memoPush(VendorCreditSyncer, [memoTaxRow(100)]).map(
      taxed()
    );
    expect(lines(payload)).toEqual([
      ["4400", 500, "INPUT2", 100],
      ["4400", 600, "NONE", undefined]
    ]);
  });

  it("sends a supplier credit with nothing recoverable as NONE for the gross", async () => {
    const payload = await memoPush(VendorCreditSyncer, [memoTaxRow(0)]).map(
      taxed()
    );
    expect(payload.LineAmountTypes).toBeUndefined();
    expect(lines(payload)).toEqual([["4400", 1200, "NONE", undefined]]);
  });

  it("sends a codeless taxed supplier credit as NONE for the gross, without percent-matching", async () => {
    const payload = await memoPush(VendorCreditSyncer, [memoTaxRow(0)]).map(
      taxed({ taxCodeId: null })
    );
    expect(payload.LineAmountTypes).toBeUndefined();
    expect(lines(payload)).toEqual([["4400", 1200, "NONE", undefined]]);
  });

  it("sends a zero-rated supplier credit at its mapped rate with TaxAmount 0", async () => {
    const payload = await memoPush(VendorCreditSyncer).map(
      memo({ taxCodeId: "tc_uk0", taxAmount: 0 })
    );
    expect(payload.LineAmountTypes).toBe("Exclusive");
    expect(payload.LineItems[0]).toMatchObject({
      UnitAmount: 250,
      TaxType: "ZERORATEDINPUT",
      TaxAmount: 0
    });
  });

  it("stops an unmapped code with the UNMAPPED_TAX_CODES Warning", async () => {
    await expect(
      memoPush(VendorCreditSyncer, [memoTaxRow(200)]).map(
        taxed({ taxCodeId: "tc_unmapped" })
      )
    ).rejects.toMatchObject({
      failure: { errorCode: "UNMAPPED_TAX_CODES", warning: true }
    });
  });
});

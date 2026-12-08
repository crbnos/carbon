// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { remoteCreateKey } from "../../../../core/create-key";
import { JournalEntrySyncError } from "../../../../core/posting";
import { jsonResponse, xeroProvider } from "../../../provider-test-fixture";
import type { Xero } from "../../models";
import {
  buildXeroCreditNoteLineItems,
  CreditMemoSyncer,
  XERO_MEMO_INCREASER_SKIP_REASON,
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

const CODES: ReadonlyMap<string, string> = new Map([["acct_reason", "4400"]]);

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

const drive = (context: {
  direction: "push" | "pull";
  localEntity: XeroMemoSource;
}) => ({ ...context, isFirstSync: true, entityId: context.localEntity.id });

describe("buildXeroCreditNoteLineItems (AccountCode-coded, no item)", () => {
  it("codes the reason account directly, quantity 1, tax-neutral", () => {
    expect(
      buildXeroCreditNoteLineItems({ memo: memo(), accountCodesById: CODES })
    ).toEqual([
      {
        Description: "Returned goods",
        Quantity: 1,
        UnitAmount: 250,
        AccountCode: "4400",
        TaxType: "NONE"
      }
    ]);
  });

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

  it("warns when the memo has no reason account (never posted)", () => {
    expect(() =>
      buildXeroCreditNoteLineItems({
        memo: memo({ reasonAccount: null }),
        accountCodesById: CODES
      })
    ).toThrowError(JournalEntrySyncError);
  });

  it("refuses sub-cent principal instead of letting Xero round it away", () => {
    expect(() =>
      buildXeroCreditNoteLineItems({
        memo: memo({ amount: 250.005 }),
        accountCodesById: CODES
      })
    ).toThrow(/Xero.*precision|Xero.*decimal/i);
  });
});

describe("VendorCreditSyncer.mapToRemote (ACCPAYCREDIT)", () => {
  it("builds a supplier memo of 250 as an AUTHORISED ACCPAYCREDIT with one account-coded line", async () => {
    const payload = await memoPush(VendorCreditSyncer).map(memo());

    expect(payload.Type).toBe("ACCPAYCREDIT");
    // Must be born AUTHORISED — Xero will not allocate a DRAFT credit note.
    expect(payload.Status).toBe("AUTHORISED");
    expect(payload.LineItems).toEqual([
      {
        Description: "Returned goods",
        Quantity: 1,
        UnitAmount: 250,
        AccountCode: "4400",
        TaxType: "NONE"
      }
    ]);
    // ContactID ONLY: any other contact field mutates the Xero contact record
    // and deletes its ContactPersons.
    expect(payload.Contact).toEqual({ ContactID: "contact-1" });
    expect(Object.keys(payload.Contact)).toEqual(["ContactID"]);
    // ACCPAYCREDIT has no Reference field — the Carbon memo id rides on
    // CreditNoteNumber instead.
    expect(payload.CreditNoteNumber).toBe("CM000001");
    expect(payload.Reference).toBeUndefined();
    expect(payload.Date).toBe("2026-09-21");
    // Untaxed: tax-neutral, so no LineAmountTypes.
    expect(payload.LineAmountTypes).toBeUndefined();
    // Base currency: no rate pinned.
    expect(payload.CurrencyRate).toBeUndefined();
  });

  it("pins CurrencyRate on a foreign memo, including a 1:1 snapshot", async () => {
    const foreign = await memoPush(VendorCreditSyncer).map(
      memo({ currencyCode: "EUR", exchangeRate: 0.8 })
    );
    expect(foreign.CurrencyCode).toBe("EUR");
    expect(foreign.CurrencyRate).toBe(0.8);

    const identity = await memoPush(VendorCreditSyncer).map(
      memo({ currencyCode: "EUR", exchangeRate: 1 })
    );
    expect(identity.CurrencyRate).toBe(1);
  });
});

describe("CreditMemoSyncer.mapToRemote (ACCRECCREDIT)", () => {
  const customerMemo = (overrides: Partial<XeroMemoSource> = {}) =>
    memo({
      direction: "Credit",
      customerId: "cus_1",
      supplierId: null,
      ...overrides
    });

  it("builds a customer memo as an AUTHORISED ACCRECCREDIT and keeps its Reference", async () => {
    const payload = await memoPush(CreditMemoSyncer).map(customerMemo());

    expect(payload.Type).toBe("ACCRECCREDIT");
    expect(payload.Status).toBe("AUTHORISED");
    expect(payload.CreditNoteNumber).toBe("CM000001");
    // Only the AR type carries Reference; Xero rejects it on an ACCPAYCREDIT.
    expect(payload.Reference).toBe("RMA-9");
    expect(payload.Contact).toEqual({ ContactID: "contact-1" });
    expect(payload.LineItems).toHaveLength(1);
    expect(payload.LineItems[0]?.AccountCode).toBe("4400");
  });
});

describe("shouldSync — the v1 increaser limitation", () => {
  // Task 7 step 7: the canonical rule all three providers share. Each closes
  // Skipped WITH a reason, never a silent drop and never a malformed push.
  it("skips a supplier + Credit memo (AP UP) naming the v1 limitation", () => {
    const result = memoPush(VendorCreditSyncer).syncer.shouldSync(
      drive({
        direction: "push",
        localEntity: memo({ direction: "Credit" })
      })
    );
    expect(result).toContain(XERO_MEMO_INCREASER_SKIP_REASON);
  });

  it("skips a customer + Debit memo (AR UP) naming the v1 limitation", () => {
    const result = memoPush(CreditMemoSyncer).syncer.shouldSync(
      drive({
        direction: "push",
        localEntity: memo({
          direction: "Debit",
          customerId: "cus_1",
          supplierId: null
        })
      })
    );
    expect(result).toContain(XERO_MEMO_INCREASER_SKIP_REASON);
  });

  it("syncs the two decreasers", () => {
    expect(
      memoPush(VendorCreditSyncer).syncer.shouldSync(
        drive({ direction: "push", localEntity: memo() })
      )
    ).toBe(true);
    expect(
      memoPush(CreditMemoSyncer).syncer.shouldSync(
        drive({
          direction: "push",
          localEntity: memo({
            direction: "Credit",
            customerId: "cus_1",
            supplierId: null
          })
        })
      )
    ).toBe(true);
  });
});

describe("shouldSync — the remaining push gates", () => {
  it("asserts its own party rather than pushing the wrong credit-note Type", () => {
    const result = memoPush(CreditMemoSyncer).syncer.shouldSync(
      drive({ direction: "push", localEntity: memo() }) // supplier memo
    );
    expect(result).toContain("has no customer");
  });

  it("skips a Draft memo", () => {
    const result = memoPush(VendorCreditSyncer).syncer.shouldSync(
      drive({
        direction: "push",
        localEntity: memo({ status: "Draft" })
      })
    );
    expect(result).toContain("must be posted");
  });

  it("parks a cross-currency application rather than guessing the allocation", () => {
    const result = memoPush(VendorCreditSyncer).syncer.shouldSync(
      drive({
        direction: "push",
        localEntity: memo({
          applications: [
            {
              id: "is_1",
              appliedDate: "2026-09-21",
              sourceAmount: 100,
              appliedAmount: 80,
              discountAmount: 0,
              writeOffAmount: 0,
              fxGainLossAmount: 0,
              sourceExchangeRate: 0.8,
              targetExchangeRate: 1,
              targetSalesInvoiceId: null,
              targetPurchaseInvoiceId: "pi_1"
            }
          ]
        })
      })
    );
    expect(result).toContain("cross-currency");
  });

  it("parks an application carrying a discount or write-off", () => {
    const result = memoPush(VendorCreditSyncer).syncer.shouldSync(
      drive({
        direction: "push",
        localEntity: memo({
          applications: [
            {
              id: "is_2",
              appliedDate: "2026-09-21",
              sourceAmount: 100,
              appliedAmount: 100,
              discountAmount: 5,
              writeOffAmount: 0,
              fxGainLossAmount: 0,
              sourceExchangeRate: 1,
              targetExchangeRate: 1,
              targetSalesInvoiceId: null,
              targetPurchaseInvoiceId: "pi_1"
            }
          ]
        })
      })
    );
    expect(result).toContain("discount");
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

describe("XeroProvider credit notes", () => {
  it("creates AUTHORISED even when the caller asks for something else", async () => {
    const key = remoteCreateKey({
      companyId: "company-1",
      operation: "creditMemo",
      localId: "memo-1"
    });
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ CreditNotes: [{ CreditNoteID: "cn-1" }] })
    );

    await xeroProvider().createCreditNote(
      {
        Type: "ACCPAYCREDIT",
        CreditNoteNumber: "CM000001",
        Contact: { ContactID: "contact-1" },
        // A credit note Xero will not allocate — the client must override it.
        Status: "DRAFT",
        LineItems: [{ Quantity: 1, UnitAmount: 250, AccountCode: "4400" }]
      },
      key
    );

    const request = requestOf(0);
    expect(request.method).toBe("POST");
    expect(request.url).toBe(
      "https://api.xero.com/api.xro/2.0/CreditNotes?unitdp=4"
    );
    expect(request.body.CreditNotes[0].Status).toBe("AUTHORISED");
    // Transient-network guard only; Xero expires the key after six minutes.
    expect(request.headers["Idempotency-Key"]).toBe(key);
  });

  it("allocates with a SEPARATE PUT to the credit note's Allocations collection", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ Allocations: [{ AllocationID: "alloc-1", Amount: 100 }] })
    );

    const allocation = await xeroProvider().allocateCreditNote("cn-1", {
      Invoice: { InvoiceID: "inv-1" },
      Amount: 100,
      Date: "2026-09-21"
    });

    const request = requestOf(0);
    // PUT, not POST, and a second round-trip — Xero forbids create-and-allocate
    // in one request.
    expect(request.method).toBe("PUT");
    expect(request.url).toBe(
      "https://api.xero.com/api.xro/2.0/CreditNotes/cn-1/Allocations"
    );
    expect(request.body).toEqual({
      Allocations: [
        { Invoice: { InvoiceID: "inv-1" }, Amount: 100, Date: "2026-09-21" }
      ]
    });
    expect(allocation.AllocationID).toBe("alloc-1");
  });

  it("refuses to pick between duplicate credit notes on a recovery read", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        CreditNotes: [{ CreditNoteID: "cn-1" }, { CreditNoteID: "cn-2" }]
      })
    );

    await expect(
      xeroProvider().getCreditNoteByNumber("CM000001")
    ).rejects.toThrow(/Multiple Xero credit notes/);
  });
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

  it("reuses the credit note the recovery read finds instead of creating a duplicate", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        CreditNotes: [
          {
            CreditNoteID: "cn-existing",
            Type: "ACCPAYCREDIT",
            Status: "AUTHORISED"
          }
        ]
      })
    );

    expect(await makeUnmappedSyncer().upsertRemote(payload(), "memo_1")).toBe(
      "cn-existing"
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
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

  it("sends a fully recoverable supplier credit as one line at the mapped purchase rate", async () => {
    const payload = await memoPush(VendorCreditSyncer, [memoTaxRow(200)]).map(
      taxed()
    );
    expect(payload.LineAmountTypes).toBe("Exclusive");
    expect(lines(payload)).toEqual([["4400", 1000, "INPUT2", 200]]);
  });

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

  it("asks for a repost when a coded taxed supplier credit has no tax ledger rows", async () => {
    await expect(
      memoPush(VendorCreditSyncer).map(taxed())
    ).rejects.toMatchObject({
      failure: {
        errorCode: "UNMAPPED_TAX_CODES",
        warning: true,
        message: expect.stringContaining("Repost the memo")
      }
    });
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

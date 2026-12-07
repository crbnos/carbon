// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { fakeDatabase } from "../../../../core/fake-database-test-fixture";
import type { Qbo } from "../../models";
import {
  buildQboPaymentSyncChange,
  getQboBillPaymentSyncEntityId,
  getQboPaymentLinkedDocuments,
  carbonPaymentIdFromNote,
  carbonPaymentNote,
  getQboPaymentSyncEntityId,
  goLiveHoldDate,
  normalizeQboPayment,
  parseQboPaymentSyncEntityId,
  type QboPayment,
  QboPaymentSyncer,
  qboSettlementAdjustmentEntry,
  qboSettlementPaymentLines
} from "../payment";

describe("composite payment sync entity id (QBO)", () => {
  it("round-trips invoice + payment ids as a prefix-less AR id", () => {
    const entityId = getQboPaymentSyncEntityId("inv-remote-1", "pay-1");
    expect(entityId).toBe("inv-remote-1:pay-1");
    expect(parseQboPaymentSyncEntityId(entityId)).toEqual({
      family: "ar",
      documentRemoteId: "inv-remote-1",
      paymentRemoteId: "pay-1"
    });
  });

  it("round-trips bill + payment ids as a `bill:`-prefixed AP id", () => {
    const entityId = getQboBillPaymentSyncEntityId("bill-remote-1", "bp-2");
    expect(entityId).toBe("bill:bill-remote-1:bp-2");
    expect(parseQboPaymentSyncEntityId(entityId)).toEqual({
      family: "ap",
      documentRemoteId: "bill-remote-1",
      paymentRemoteId: "bp-2"
    });
  });

  it("throws on malformed ids (both families)", () => {
    expect(() => parseQboPaymentSyncEntityId("no-separator")).toThrow(
      /Invalid QuickBooks Online payment sync entity id/
    );
    expect(() => parseQboPaymentSyncEntityId(":pay-1")).toThrow(
      /Invalid QuickBooks Online payment sync entity id/
    );
    expect(() => parseQboPaymentSyncEntityId("inv-1:")).toThrow(
      /Invalid QuickBooks Online payment sync entity id/
    );
    expect(() => parseQboPaymentSyncEntityId("bill:no-separator")).toThrow(
      /Invalid QuickBooks Online payment sync entity id/
    );
    expect(() => parseQboPaymentSyncEntityId("bill:b-1:")).toThrow(
      /Invalid QuickBooks Online payment sync entity id/
    );
  });
});

describe("getQboPaymentLinkedDocuments", () => {
  it("extracts one bill per line for a BillPayment (AP)", () => {
    const billPayment: Qbo.BillPayment = {
      Id: "bp-1",
      TotalAmt: 800,
      Line: [
        { Amount: 500, LinkedTxn: [{ TxnId: "bill-1", TxnType: "Bill" }] },
        { Amount: 300, LinkedTxn: [{ TxnId: "bill-2", TxnType: "Bill" }] }
      ]
    };
    expect(getQboPaymentLinkedDocuments(billPayment, "Bill")).toEqual([
      { remoteId: "bill-1", amount: 500 },
      { remoteId: "bill-2", amount: 300 }
    ]);
  });

  it("ignores non-matching TxnTypes", () => {
    const payment: Qbo.Payment = {
      Id: "pay-1",
      Line: [
        { Amount: 100, LinkedTxn: [{ TxnId: "inv-1", TxnType: "Invoice" }] },
        {
          Amount: 0,
          LinkedTxn: [{ TxnId: "credit-1", TxnType: "CreditMemo" }]
        }
      ]
    };
    expect(getQboPaymentLinkedDocuments(payment, "Invoice")).toEqual([
      { remoteId: "inv-1", amount: 100 }
    ]);
  });
});

describe("buildQboPaymentSyncChange", () => {
  it("builds the AP composite from the first linked bill", () => {
    const billPayment: Qbo.BillPayment = {
      Id: "bp-1",
      Line: [
        { Amount: 500, LinkedTxn: [{ TxnId: "bill-1", TxnType: "Bill" }] },
        { Amount: 300, LinkedTxn: [{ TxnId: "bill-2", TxnType: "Bill" }] }
      ]
    };
    expect(buildQboPaymentSyncChange(billPayment, "ap")).toEqual({
      documentRemoteId: "bill-1",
      entityId: "bill:bill-1:bp-1"
    });
  });

  it("builds the AR composite from the first linked invoice", () => {
    const payment: Qbo.Payment = {
      Id: "pay-1",
      Line: [
        { Amount: 125, LinkedTxn: [{ TxnId: "inv-1", TxnType: "Invoice" }] }
      ]
    };
    expect(buildQboPaymentSyncChange(payment, "ar")).toEqual({
      documentRemoteId: "inv-1",
      entityId: "inv-1:pay-1"
    });
  });

  it("returns null when the payment settles no document", () => {
    expect(
      buildQboPaymentSyncChange({ Id: "bp-1", Line: [] }, "ap")
    ).toBeNull();
  });
});

describe("normalizeQboPayment", () => {
  it("normalizes a single-bill BillPayment to a settled AP NormalizedPayment", () => {
    const normalized = normalizeQboPayment(
      {
        Id: "bp-1",
        TotalAmt: 500,
        TxnDate: "2026-08-01",
        CurrencyRef: { value: "USD" },
        Line: [
          { Amount: 500, LinkedTxn: [{ TxnId: "bill-9", TxnType: "Bill" }] }
        ],
        MetaData: { LastUpdatedTime: "2026-08-01T10:00:00-07:00" }
      },
      "bill:bill-9:bp-1"
    );

    expect(normalized).toEqual({
      family: "ap",
      documentRemoteId: "bill-9",
      paymentRemoteId: "bp-1",
      amount: 500,
      currencyCode: "USD",
      exchangeRate: null,
      paidDate: "2026-08-01",
      reference: "bp-1",
      status: "settled",
      linkedDocuments: [{ remoteId: "bill-9", amount: 500 }]
    });
  });

  it("fans a multi-bill BillPayment out into per-bill linkedDocuments", () => {
    const normalized = normalizeQboPayment(
      {
        Id: "bp-2",
        TotalAmt: 800,
        TxnDate: "2026-08-02",
        CurrencyRef: { value: "USD" },
        ExchangeRate: 1,
        Line: [
          { Amount: 500, LinkedTxn: [{ TxnId: "bill-1", TxnType: "Bill" }] },
          { Amount: 300, LinkedTxn: [{ TxnId: "bill-2", TxnType: "Bill" }] }
        ],
        MetaData: { LastUpdatedTime: "2026-08-02T10:00:00-07:00" }
      },
      // The composite carries the FIRST linked bill.
      "bill:bill-1:bp-2"
    );

    expect(normalized.family).toBe("ap");
    expect(normalized.documentRemoteId).toBe("bill-1");
    expect(normalized.amount).toBe(800);
    expect(normalized.linkedDocuments).toEqual([
      { remoteId: "bill-1", amount: 500 },
      { remoteId: "bill-2", amount: 300 }
    ]);
  });

  it("normalizes a Payment to a settled AR NormalizedPayment", () => {
    const normalized = normalizeQboPayment(
      {
        Id: "pay-1",
        TotalAmt: 125,
        TxnDate: "2026-07-15",
        CurrencyRef: { value: "EUR" },
        ExchangeRate: 1.1,
        Line: [
          { Amount: 125, LinkedTxn: [{ TxnId: "inv-1", TxnType: "Invoice" }] }
        ],
        MetaData: { LastUpdatedTime: "2026-07-15T10:00:00-07:00" }
      },
      "inv-1:pay-1"
    );

    expect(normalized).toEqual({
      family: "ar",
      documentRemoteId: "inv-1",
      paymentRemoteId: "pay-1",
      amount: 125,
      currencyCode: "EUR",
      exchangeRate: 1 / 1.1,
      paidDate: "2026-07-15",
      reference: "pay-1",
      status: "settled",
      linkedDocuments: [{ remoteId: "inv-1", amount: 125 }]
    });
  });

  it("maps a voided payment (TotalAmt 0) to void with no positive linkedDocuments", () => {
    const normalized = normalizeQboPayment(
      {
        Id: "bp-3",
        TotalAmt: 0,
        TxnDate: "2026-08-03",
        CurrencyRef: { value: "USD" },
        Line: [
          { Amount: 0, LinkedTxn: [{ TxnId: "bill-9", TxnType: "Bill" }] }
        ],
        MetaData: { LastUpdatedTime: "2026-08-03T10:00:00-07:00" }
      },
      "bill:bill-9:bp-3"
    );
    expect(normalized.status).toBe("void");
    expect(normalized.family).toBe("ap");
    expect(normalized.documentRemoteId).toBe("bill-9");
    // Zeroed lines drop out — the core reverses via the documentRemoteId fallback.
    expect(normalized.linkedDocuments).toBeUndefined();
  });
});

describe("QboPaymentSyncer.fetchRemote tombstone (hard delete → void)", () => {
  function makeFetchSyncer(getResult: QboPayment | null) {
    const syncer = new QboPaymentSyncer({
      database: {} as never,
      companyId: "company-1",
      provider: {
        id: "quickbooks",
        getBillPayment: async () => getResult,
        getPayment: async () => getResult
      } as never,
      config: {
        enabled: true,
        direction: "pull-from-accounting",
        owner: "accounting"
      },
      entityType: "payment"
    });
    return syncer;
  }

  it("returns a bare tombstone marker when a BillPayment 404s → normalizes to void", async () => {
    const syncer = makeFetchSyncer(null);
    const tombstone = await syncer.fetchRemote("bill:bill-9:bp-1");
    expect(tombstone).toEqual({ Id: "bp-1" });

    // The tombstone flows through mapToNormalized to a reversing (void) payment
    // built purely from the parsed composite id (amount 0, no linkedDocuments)
    // → upsertLocalPaymentDraft returns postAction "void" → post-payment
    // { type: "void" }.
    const normalized = normalizeQboPayment(
      tombstone as QboPayment,
      "bill:bill-9:bp-1"
    );
    expect(normalized.status).toBe("void");
    expect(normalized.family).toBe("ap");
    expect(normalized.documentRemoteId).toBe("bill-9");
    expect(normalized.amount).toBe(0);
    expect(normalized.linkedDocuments).toBeUndefined();
  });

  it("passes a found payment through unchanged (no tombstone)", async () => {
    const real: QboPayment = {
      Id: "bp-1",
      TotalAmt: 500,
      Line: [{ Amount: 500, LinkedTxn: [{ TxnId: "bill-9", TxnType: "Bill" }] }]
    };
    const syncer = makeFetchSyncer(real);
    expect(await syncer.fetchRemote("bill:bill-9:bp-1")).toBe(real);
  });
});

// Worked example: a 100.00 invoice settled by 95.00 cash, a 3.00 early-payment
// discount and a 2.00 write-off. The entry moves 5.00 off the customer's
// receivable; the payment applies 100.00 to the invoice and 5.00 of the
// entry, for a total of the 95.00 cash.
describe("settlement discounts and write-offs", () => {
  const accounts = {
    control: { value: "84" },
    discount: { value: "91" },
    writeOff: { value: "92" }
  };

  it("credits the customer's receivable with the discount and write-off", () => {
    expect(
      qboSettlementAdjustmentEntry({
        family: "ar",
        discount: 3,
        writeOff: 2,
        accounts,
        counterparty: { value: "58" },
        date: "2026-12-07",
        note: "Carbon payment PAY-1: discount and write-off"
      })
    ).toEqual({
      TxnDate: "2026-12-07",
      PrivateNote: "Carbon payment PAY-1: discount and write-off",
      Line: [
        {
          Description: "Payment discount",
          Amount: 3,
          DetailType: "JournalEntryLineDetail",
          JournalEntryLineDetail: {
            PostingType: "Debit",
            AccountRef: { value: "91" }
          }
        },
        {
          Description: "Write-off",
          Amount: 2,
          DetailType: "JournalEntryLineDetail",
          JournalEntryLineDetail: {
            PostingType: "Debit",
            AccountRef: { value: "92" }
          }
        },
        {
          Description: "Settled by payment",
          Amount: 5,
          DetailType: "JournalEntryLineDetail",
          JournalEntryLineDetail: {
            PostingType: "Credit",
            AccountRef: { value: "84" },
            Entity: { Type: "Customer", EntityRef: { value: "58" } }
          }
        }
      ]
    });
  });

  it("debits the vendor's payable with a supplier discount", () => {
    expect(
      qboSettlementAdjustmentEntry({
        family: "ap",
        discount: 3,
        writeOff: 0,
        accounts,
        counterparty: { value: "41" },
        date: "2026-12-07",
        note: "n"
      }).Line.map((line) => [
        line.Amount,
        line.JournalEntryLineDetail.PostingType,
        line.JournalEntryLineDetail.AccountRef.value,
        line.JournalEntryLineDetail.Entity?.Type ?? null
      ])
    ).toEqual([
      [3, "Credit", "91", null],
      [3, "Debit", "84", "Vendor"]
    ]);
  });

  it("applies the document for cash plus adjustment and the entry for the adjustment", () => {
    expect(
      qboSettlementPaymentLines({
        documentRemoteId: "130",
        documentType: "Invoice",
        cash: 95,
        adjustment: 5,
        adjustmentEntryId: "171"
      })
    ).toEqual([
      { Amount: 100, LinkedTxn: [{ TxnId: "130", TxnType: "Invoice" }] },
      { Amount: 5, LinkedTxn: [{ TxnId: "171", TxnType: "JournalEntry" }] }
    ]);
  });

  it("applies cash alone when nothing was adjusted", () => {
    expect(
      qboSettlementPaymentLines({
        documentRemoteId: "130",
        documentType: "Bill",
        cash: 95,
        adjustment: 0,
        adjustmentEntryId: null
      })
    ).toEqual([{ Amount: 95, LinkedTxn: [{ TxnId: "130", TxnType: "Bill" }] }]);
  });
});

describe("goLiveHoldDate", () => {
  it.each([
    ["before the go-live date", "2026-10-31", "2026-11-01"],
    ["on it", "2026-11-01", null],
    ["with no posting date", null, null]
  ])(
    "holds a settled document dated %s accordingly",
    (_, postingDate, held) => {
      expect(goLiveHoldDate({ goLiveDate: "2026-11-01", postingDate })).toBe(
        held
      );
    }
  );

  it("holds nothing without a go-live date", () => {
    expect(
      goLiveHoldDate({ goLiveDate: null, postingDate: "2026-10-31" })
    ).toBeNull();
  });
});

describe("Carbon payment note", () => {
  // A pull of a payment Carbon made, after its link was cleared, recorded
  // the cash again: the note lets the pull link it instead.
  it("names the Carbon payment and reads back from QuickBooks", () => {
    expect(
      carbonPaymentIdFromNote(carbonPaymentNote("dcb7kaci60h0l5nb3pr0"))
    ).toBe("dcb7kaci60h0l5nb3pr0");
  });

  it("reads nothing from a note someone wrote in QuickBooks", () => {
    expect(carbonPaymentIdFromNote("Paid by check 1042")).toBeNull();
    expect(carbonPaymentIdFromNote(undefined)).toBeNull();
  });
});

describe("QboPaymentSyncer pull ownership", () => {
  const shouldSync = (
    mappings: Array<{
      entityType: string;
      entityId: string;
      externalId: string;
    }>,
    remote: QboPayment
  ) =>
    (
      new QboPaymentSyncer({
        database: fakeDatabase({
          companyIntegration: [
            { id: "quickbooks", companyId: "company-1", metadata: {} }
          ],
          externalIntegrationMapping: mappings.map((row) => ({
            ...row,
            integration: "quickbooks",
            companyId: "company-1"
          }))
        }).database,
        companyId: "company-1",
        provider: { id: "quickbooks" } as never,
        config: { enabled: true, direction: "two-way", owner: "carbon" },
        entityType: "payment"
      }) as unknown as {
        shouldSync(context: {
          direction: "pull";
          entityId: string;
          isFirstSync: boolean;
          remoteEntity: QboPayment;
        }): Promise<boolean | string>;
      }
    ).shouldSync({
      direction: "pull",
      entityId: "272:273",
      isFirstSync: false,
      remoteEntity: remote
    });

  // Live: a QuickBooks payment whose first line settled a QuickBooks-only
  // invoice was deleted there; its stub has no lines, and the Carbon payment
  // stayed Posted.
  it("takes a payment Carbon recorded, whatever its first line", async () => {
    expect(
      await shouldSync(
        [{ entityType: "payment", entityId: "pay_1", externalId: "272:273" }],
        { Id: "273" } as QboPayment
      )
    ).toBe(true);
  });

  it("takes a payment whose second line settles a Carbon invoice", async () => {
    expect(
      await shouldSync(
        [{ entityType: "invoice", entityId: "inv_1", externalId: "269" }],
        {
          Id: "273",
          TotalAmt: 335,
          Line: [
            { Amount: 60, LinkedTxn: [{ TxnId: "272", TxnType: "Invoice" }] },
            { Amount: 275, LinkedTxn: [{ TxnId: "269", TxnType: "Invoice" }] }
          ]
        } as QboPayment
      )
    ).toBe(true);
  });

  it("skips a payment that settles no Carbon document", async () => {
    expect(
      await shouldSync([], {
        Id: "273",
        TotalAmt: 60,
        Line: [
          { Amount: 60, LinkedTxn: [{ TxnId: "272", TxnType: "Invoice" }] }
        ]
      } as QboPayment)
    ).toMatch(/has no Carbon mapping/);
  });
});

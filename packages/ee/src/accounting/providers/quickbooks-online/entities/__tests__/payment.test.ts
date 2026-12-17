// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import type { Qbo } from "../../models";
import {
  buildQboPaymentSyncChange,
  getQboPaymentLinkedDocuments,
  carbonPaymentIdFromNote,
  carbonPaymentNote,
  goLiveHoldDate,
  normalizeQboPayment,
  parseQboPaymentSyncEntityId,
  type QboPayment,
  QboPaymentSyncer
} from "../payment";

describe("composite payment sync entity id (QBO)", () => {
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
});

// A settled document dated before the go-live date, or before its family
// began syncing, is the ledger's already: pushed with its payment it would be
// counted twice.
describe("goLiveHoldDate", () => {
  const settings = {
    syncFromDate: "2026-11-01",
    familyStartDates: { ap: "2026-11-15" }
  };

  it.each([
    {
      case: "a bill dated before its family began names that start",
      family: "ap" as const,
      postingDate: "2026-11-10",
      held: "2026-11-15"
    },
    {
      case: "an invoice dated before the go-live date names it",
      family: "ar" as const,
      postingDate: "2026-10-31",
      held: "2026-11-01"
    },
    {
      case: "an invoice dated on the go-live date goes",
      family: "ar" as const,
      postingDate: "2026-11-01",
      held: null
    },
    {
      case: "a document with no posting date goes",
      family: "ap" as const,
      postingDate: null,
      held: null
    }
  ])("$case", ({ family, postingDate, held }) => {
    expect(goLiveHoldDate({ settings, family, postingDate })).toBe(held);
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

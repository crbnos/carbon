// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AccountingApiError } from "../../../../core/utils";
import { jsonResponse, qboProvider } from "../../../provider-test-fixture";
import {
  createApplyingAdjustment,
  qboSettlementAdjustmentEntry,
  qboSettlementPaymentLines,
  removeQboPayment
} from "../payment-settlement";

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

  it("applies each document for cash plus adjustment and the entry for all adjustments", () => {
    expect(
      qboSettlementPaymentLines({
        documents: [
          { remoteId: "130", cash: 95, adjustment: 5 },
          { remoteId: "131", cash: 40, adjustment: 0 },
          { remoteId: "132", cash: 18, adjustment: 2 }
        ],
        documentType: "Invoice",
        adjustmentEntryId: "171"
      })
    ).toEqual([
      { Amount: 100, LinkedTxn: [{ TxnId: "130", TxnType: "Invoice" }] },
      { Amount: 40, LinkedTxn: [{ TxnId: "131", TxnType: "Invoice" }] },
      { Amount: 20, LinkedTxn: [{ TxnId: "132", TxnType: "Invoice" }] },
      { Amount: 7, LinkedTxn: [{ TxnId: "171", TxnType: "JournalEntry" }] }
    ]);
  });

  it("applies cash alone when nothing was adjusted", () => {
    expect(
      qboSettlementPaymentLines({
        documents: [{ remoteId: "130", cash: 95, adjustment: 0 }],
        documentType: "Bill",
        adjustmentEntryId: null
      })
    ).toEqual([{ Amount: 95, LinkedTxn: [{ TxnId: "130", TxnType: "Bill" }] }]);
  });
});

/**
 * QuickBooks over HTTP: every record reads back at SyncToken 0, and a removal
 * of a record in `refused` answers with a fault. Each request is kept as
 * "METHOD /resource…" without the company path and minor version.
 */
function fakeQuickBooks(refused: string[] = []) {
  const requests: string[] = [];
  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = new URL(String(input));
      const path = url.pathname.replace(/^\/v3\/company\/[^/]+/, "");
      url.searchParams.delete("minorversion");
      const query = url.searchParams.toString();
      const method = init.method ?? "GET";
      requests.push(`${method} ${path}${query ? `?${query}` : ""}`);
      const [, resource, id] = path.split("/");
      if (method === "GET") {
        return jsonResponse({
          [envelopes[resource!]!]: { Id: id, SyncToken: "0" }
        });
      }
      const { Id } = JSON.parse(String(init.body)) as { Id: string };
      return refused.includes(`${resource}/${Id}`)
        ? jsonResponse(
            {
              Fault: {
                Error: [{ Message: "Transaction is in use", code: "6000" }],
                type: "ValidationFault"
              }
            },
            400
          )
        : jsonResponse({});
    }
  );
  return requests;
}

const envelopes: Record<string, string> = {
  payment: "Payment",
  billpayment: "BillPayment",
  journalentry: "JournalEntry"
};

beforeEach(() => {
  vi.stubGlobal("fetch", async () => {
    throw new Error("no QuickBooks stub for this test");
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

// An adjustment entry no payment applies is an open credit on the customer
// or vendor in QuickBooks.
describe("the adjustment entry of a payment that was not created", () => {
  const paymentRefused = new Error("payment create refused");

  it("is removed, and the payment's failure is what the push reports", async () => {
    const requests = fakeQuickBooks();

    await expect(
      createApplyingAdjustment(qboProvider(), "171", () =>
        Promise.reject(paymentRefused)
      )
    ).rejects.toBe(paymentRefused);
    expect(requests).toEqual([
      "GET /journalentry/171",
      "POST /journalentry?operation=delete"
    ]);
  });

  it("stays when QuickBooks refuses its removal, and the payment's failure is still what the push reports", async () => {
    const requests = fakeQuickBooks(["journalentry/171"]);

    await expect(
      createApplyingAdjustment(qboProvider(), "171", () =>
        Promise.reject(paymentRefused)
      )
    ).rejects.toBe(paymentRefused);
    expect(requests).toEqual([
      "GET /journalentry/171",
      "POST /journalentry?operation=delete"
    ]);
  });

  it("is kept when the payment is created", async () => {
    const requests = fakeQuickBooks();

    await expect(
      createApplyingAdjustment(qboProvider(), "171", async () => "payment-9")
    ).resolves.toBe("payment-9");
    expect(requests).toEqual([]);
  });
});

describe("a voided payment Carbon pushed", () => {
  it("is removed from QuickBooks before the adjustment entry it applied", async () => {
    const requests = fakeQuickBooks();

    await removeQboPayment(
      qboProvider(),
      { resource: "payment", remoteId: "160" },
      { qboAdjustmentEntryId: "171" }
    );

    expect(requests).toEqual([
      "GET /payment/160",
      "POST /payment?operation=update&include=void",
      "GET /journalentry/171",
      "POST /journalentry?operation=delete"
    ]);
  });

  // QuickBooks refuses to delete an entry a payment still applies.
  it("keeps its adjustment entry while QuickBooks refuses to void the payment", async () => {
    const requests = fakeQuickBooks(["billpayment/160"]);

    await expect(
      removeQboPayment(
        qboProvider(),
        { resource: "billpayment", remoteId: "160" },
        { qboAdjustmentEntryId: "171" }
      )
    ).rejects.toBeInstanceOf(AccountingApiError);
    expect(requests).toEqual([
      "GET /billpayment/160",
      "POST /billpayment?operation=update&include=void"
    ]);
  });

  it("with no adjustment removes the payment alone", async () => {
    const requests = fakeQuickBooks();

    await removeQboPayment(
      qboProvider(),
      { resource: "billpayment", remoteId: "160" },
      null
    );

    expect(requests).toEqual([
      "GET /billpayment/160",
      "POST /billpayment?operation=update&include=void"
    ]);
  });
});

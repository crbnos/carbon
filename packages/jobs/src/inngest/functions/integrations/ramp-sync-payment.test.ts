// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { PaymentRequestRow } from "@carbon/database/payment-requests";
import { describe, expect, it } from "vitest";
import {
  assertNoLegacyUntrackedPayment,
  ensureRampPaymentPosted,
  finishedRampBillPayment,
  groupRampBillsByPayment,
  preserveStagedPaymentExchangeRate,
  rampBatchPaymentRefusal,
  rampBillPaymentDay,
  rampPaymentDate,
  resolvePaymentSource,
  sortRampPaymentMappings,
  splitRampBatchPayment
} from "./ramp-sync-payment";

describe("resumable Ramp payments", () => {
  type Deps = Parameters<typeof ensureRampPaymentPosted>[0];
  type Case = {
    postAction: Awaited<ReturnType<Deps["stage"]>>["postAction"];
    postError?: string;
    status: Awaited<ReturnType<Deps["readStatus"]>>;
  };

  async function run({ postAction, postError, status }: Case) {
    const posted: string[] = [];
    const result = await ensureRampPaymentPosted({
      stage: async () => ({ paymentRowId: "pay-1", postAction }),
      post: async (id) => {
        posted.push(id);
        return { error: postError !== undefined, message: postError };
      },
      readStatus: async () => status
    }).catch((error: Error) => error.message);
    return { posted, result };
  }

  // The stored status is the truth: a lost response can still have posted.
  it.each<[string, Case, string[], unknown]>([
    [
      "posts a staged Draft",
      { postAction: "post", status: "Posted" },
      ["pay-1"],
      { paymentRowId: "pay-1" }
    ],
    [
      "does not repost one already Posted",
      { postAction: "none", status: "Posted" },
      [],
      { paymentRowId: "pay-1" }
    ],
    [
      "accepts a lost response when the payment is Posted",
      { postAction: "post", postError: "request timed out", status: "Posted" },
      ["pay-1"],
      { paymentRowId: "pay-1" }
    ],
    [
      "fails with the posting's error while it stays Draft",
      { postAction: "post", postError: "request timed out", status: "Draft" },
      ["pay-1"],
      "request timed out"
    ],
    [
      "fails when a clean response left it Draft",
      { postAction: "post", status: "Draft" },
      ["pay-1"],
      "Payment pay-1 is Draft, not Posted"
    ],
    [
      "fails when the payment is gone",
      { postAction: "none", status: null },
      [],
      "Payment pay-1 is missing, not Posted"
    ]
  ])("%s", async (_, input, posted, result) => {
    expect(await run(input)).toEqual({ posted, result });
  });

  it("refuses to guess the mapping for a legacy untracked payment", () => {
    expect(() =>
      assertNoLegacyUntrackedPayment(false, "legacy-payment")
    ).toThrow("requires operator reconciliation");
    expect(() =>
      assertNoLegacyUntrackedPayment(true, "legacy-payment")
    ).not.toThrow();
  });

  it("keeps the original source FX snapshot when resuming a Draft", () => {
    expect(preserveStagedPaymentExchangeRate(1.2, 1.15)).toBe(1.15);
    expect(preserveStagedPaymentExchangeRate(1.2, null)).toBe(1.2);
  });
});

describe("the account a Ramp bill payment comes out of", () => {
  const accounts = {
    statementBankAccountId: "bank",
    card: { accountId: "card" }
  };

  it("pays a card payment from the card account, with its transactions once each", () => {
    expect(
      resolvePaymentSource(accounts, {
        id: "bp-1",
        payment_method: "CARD",
        details: { transaction_ids: ["t1", "t2", "t1"] }
      })
    ).toEqual({ bankAccount: "card", cardTransactionIds: ["t1", "t2"] });
  });

  it.each([[null], [[]]])(
    "fails a card payment with no matched transaction (%j)",
    (transactionIds) => {
      expect(
        resolvePaymentSource(accounts, {
          id: "bp-1",
          payment_method: "CARD",
          details: { transaction_ids: transactionIds }
        })
      ).toEqual({
        error: "Ramp has matched no card transaction to this bill payment"
      });
    }
  );

  it("fails a card payment when the card has no account", () => {
    expect(
      resolvePaymentSource(
        { ...accounts, card: { error: "No card account" } },
        {
          id: "bp-1",
          payment_method: "CARD",
          details: { transaction_ids: ["t1"] }
        }
      )
    ).toEqual({ error: "No card account" });
  });

  it("pays a bank rail from the statement bank account", () => {
    expect(
      resolvePaymentSource(accounts, { id: "bp-1", payment_method: "ACH" })
    ).toEqual({ bankAccount: "bank", cardTransactionIds: [] });
  });

  it("fails a bank rail without a statement bank account", () => {
    expect(
      resolvePaymentSource(
        { ...accounts, statementBankAccountId: null },
        { id: "bp-1", payment_method: "ACH" }
      )
    ).toEqual({
      error: "Set the Ramp bank account to sync bank-paid bills"
    });
  });

  // Guessing an offset account would post the payment from the wrong place.
  it("fails a method it does not know", () => {
    expect(
      resolvePaymentSource(accounts, { id: "bp-1", payment_method: "CRYPTO" })
    ).toEqual({ error: "Unsupported Ramp bill payment method: CRYPTO" });
  });
});

describe("rampPaymentDate", () => {
  it("keeps Ramp's paid date on or after the invoice's posting", () => {
    expect(rampPaymentDate("2026-11-10", "2026-11-01")).toBe("2026-11-10");
    expect(rampPaymentDate("2026-11-10", "2026-11-10")).toBe("2026-11-10");
    expect(rampPaymentDate("2026-11-10", null)).toBe("2026-11-10");
  });

  it("moves a payment Ramp made before the bill synced to the invoice's posting", () => {
    expect(rampPaymentDate("2026-11-10", "2026-11-18")).toBe("2026-11-18");
  });

  it("has no date without Ramp's", () => {
    expect(rampPaymentDate(null, "2026-11-18")).toBeNull();
  });
});

// Ramp posts a payment to the ledger it feeds on the day it completed. A
// payment started on 30 November and completed on 2 December is a December
// payment there, so Carbon's must be too.
describe("rampBillPaymentDay", () => {
  const started = {
    payment_method: "ACH",
    effective_date: "2026-11-30T00:00:00+00:00",
    payment_date: "2026-11-28T00:00:00+00:00"
  };

  it("is the day the payment started without a completion", () => {
    expect(rampBillPaymentDay(started)).toBe("2026-11-30");
    expect(
      rampBillPaymentDay({ effective_date: null, payment_date: "2026-11-28" })
    ).toBe("2026-11-28");
  });

  it("is the company's business day the payment completed on", () => {
    // 03:00 UTC on 2 December is still 1 December in New York.
    const paidAt = "2026-12-02T03:00:00+00:00";
    expect(
      rampBillPaymentDay(started, { paidAt, timeZone: "America/New_York" })
    ).toBe("2026-12-01");
    expect(rampBillPaymentDay(started, { paidAt, timeZone: "UTC" })).toBe(
      "2026-12-02"
    );
  });

  it.each([
    ["missing", null],
    ["not an instant", "2 December"]
  ])("keeps the start day when the completion is %s", (_, paidAt) => {
    expect(
      rampBillPaymentDay(started, { paidAt, timeZone: "America/New_York" })
    ).toBe("2026-11-30");
  });

  // Ramp marks a card-paid bill paid when it matches the charge, which the
  // other ledger already holds on the day of the charge.
  it("keeps the start day for a bill paid by card", () => {
    expect(
      rampBillPaymentDay(
        { ...started, payment_method: "CARD" },
        { paidAt: "2026-12-02T15:00:00+00:00", timeZone: "UTC" }
      )
    ).toBe("2026-11-30");
  });
});

describe("sortRampPaymentMappings", () => {
  it("sorts a page's mappings into invoices, unconfirmed bills and payment rows", () => {
    expect(
      sortRampPaymentMappings([
        {
          entityType: "bill",
          entityId: "inv-1",
          externalId: "bill-1",
          metadata: {}
        },
        {
          entityType: "bill",
          entityId: "inv-2",
          externalId: "bill-2",
          metadata: { linkedByHand: true }
        },
        {
          entityType: "payment",
          entityId: "pay-1",
          externalId: "rp-1",
          metadata: null
        },
        // A staged payment's entity id carries a suffix after its row id.
        {
          entityType: "payment",
          entityId: "pay-2:x",
          externalId: "rp-2",
          metadata: null
        },
        {
          entityType: "bill",
          entityId: "inv-3",
          externalId: null,
          metadata: null
        }
      ])
    ).toEqual({
      invoiceIds: new Map([["bill-1", "inv-1"]]),
      unconfirmedBillIds: new Set(["bill-2"]),
      paymentRowByRampId: new Map([
        ["rp-1", "pay-1"],
        ["rp-2", "pay-2"]
      ])
    });
  });
});

describe("finishedRampBillPayment", () => {
  const links = {
    invoiceDeepLinkUrl: (id: string) => `/invoice/${id}`,
    purchaseOrderDeepLinkUrl: (id: string) => `/order/${id}`
  };
  const request = (overrides: Partial<PaymentRequestRow>) =>
    ({
      id: "preq_1",
      purchaseInvoiceId: "inv-1",
      purchaseOrderId: null,
      status: "Paid",
      paymentId: "pay-1",
      ...overrides
    }) as PaymentRequestRow;

  it.each<[string, Parameters<typeof finishedRampBillPayment>[1], unknown]>([
    [
      "confirms a Posted bill payment again",
      {
        paymentRampId: "rp-1",
        postedPaymentId: "pay-1",
        invoiceId: "inv-1",
        request: undefined
      },
      { id: "rp-1", referenceId: "pay-1", deepLinkUrl: "/invoice/inv-1" }
    ],
    [
      "stages a payment that is not Posted",
      {
        paymentRampId: "rp-1",
        postedPaymentId: undefined,
        invoiceId: "inv-1",
        request: undefined
      },
      null
    ],
    [
      "lets the full path report a bill with no invoice",
      {
        paymentRampId: "rp-1",
        postedPaymentId: "pay-1",
        invoiceId: undefined,
        request: undefined
      },
      null
    ],
    [
      "confirms a request Paid by this payment",
      {
        paymentRampId: "rp-1",
        postedPaymentId: "pay-1",
        invoiceId: undefined,
        request: request({})
      },
      { id: "rp-1", referenceId: "pay-1", deepLinkUrl: "/invoice/inv-1" }
    ],
    [
      "links a deposit request to its order",
      {
        paymentRampId: "rp-1",
        postedPaymentId: "pay-1",
        invoiceId: undefined,
        request: request({ purchaseInvoiceId: null, purchaseOrderId: "po-1" })
      },
      { id: "rp-1", referenceId: "pay-1", deepLinkUrl: "/order/po-1" }
    ],
    [
      "settles a request a run posted but did not mark Paid",
      {
        paymentRampId: "rp-1",
        postedPaymentId: "pay-1",
        invoiceId: undefined,
        request: request({ status: "Sent", paymentId: null })
      },
      null
    ],
    [
      "lets the full path refuse a request Paid by another payment",
      {
        paymentRampId: "rp-1",
        postedPaymentId: "pay-1",
        invoiceId: undefined,
        request: request({ paymentId: "pay-9" })
      },
      null
    ]
  ])("%s", (_, args, expected) => {
    expect(finishedRampBillPayment(links, args)).toEqual(expected);
  });
});

describe("Ramp payments that pay several bills", () => {
  const paid = (billId: string, paymentId?: string) => ({
    bill: { id: billId, payment: paymentId ? { id: paymentId } : {} }
  });

  it("groups bills by the Ramp payment that paid them, across pages", () => {
    const groups = groupRampBillsByPayment([
      paid("b1", "ach-1"),
      paid("b2", "ach-2"),
      paid("b3", "ach-1"),
      paid("b4")
    ]);
    expect(groups.map((g) => g.map(({ bill }) => bill.id))).toEqual([
      ["b1", "b3"],
      ["b2"],
      ["b4"]
    ]);
  });

  // Goodwin's 11/19 ACH: four bills, $96,570.49.
  const goodwin = [33754.79, 49233, 11895.2, 1687.5];

  it("settles each bill at its total when every bill carries the whole payment", () => {
    expect(
      splitRampBatchPayment(
        goodwin.map((amount, i) => ({
          billId: `b${i}`,
          billAmount: amount,
          paymentAmount: 96570.49
        }))
      )
    ).toEqual({
      total: 96570.49,
      settlements: goodwin.map((amount, i) => ({ billId: `b${i}`, amount }))
    });
  });

  it("settles each bill at its share when Ramp reports shares", () => {
    const split = splitRampBatchPayment([
      { billId: "b1", billAmount: 285642, paymentAmount: 285642 },
      { billId: "b2", billAmount: 109912.59, paymentAmount: 100000 }
    ]);
    expect(split).toMatchObject({
      settlements: [
        { billId: "b1", amount: 285642 },
        { billId: "b2", amount: 100000 }
      ]
    });
    expect((split as { total: number }).total).toBeCloseTo(385642, 2);
  });

  it("refuses amounts that are neither the whole payment nor shares", () => {
    expect(
      splitRampBatchPayment([
        { billId: "b1", billAmount: 100, paymentAmount: 150 },
        { billId: "b2", billAmount: 100, paymentAmount: 150 }
      ])
    ).toEqual({ error: expect.stringContaining("matches neither") });
  });

  const ach = { id: "ach-1", payment_method: "ACH" };
  const mapped = (billId: string, invoiceId: string | null) => ({
    bill: { id: billId, payment: ach },
    invoiceId
  });

  it("refuses a payment one of whose bills is unmapped", () => {
    expect(
      rampBatchPaymentRefusal([
        mapped("b1", "inv-b1"),
        {
          bill: { id: "b2", invoice_number: "12739962", payment: ach },
          invoiceId: null
        }
      ])
    ).toBe("Bill 12739962 was never synced to Carbon — sync the bill first");
  });

  it("refuses a deposit request paid together with other bills", () => {
    expect(
      rampBatchPaymentRefusal([
        mapped("b1", "inv-b1"),
        {
          ...mapped("b2", "inv-b2"),
          request: { id: "req", purchaseOrderId: "po" } as PaymentRequestRow
        }
      ])
    ).toContain("deposit request");
  });

  it("refuses two bills that map to one invoice", () => {
    expect(
      rampBatchPaymentRefusal([mapped("b1", "inv-1"), mapped("b2", "inv-1")])
    ).toBe("Two bills in this Ramp payment map to one Carbon invoice");
  });

  it("accepts bills that each map to their own invoice", () => {
    expect(
      rampBatchPaymentRefusal([mapped("b1", "inv-1"), mapped("b2", "inv-2")])
    ).toBeNull();
  });
});

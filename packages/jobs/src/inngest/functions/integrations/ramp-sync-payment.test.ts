// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  assertNoLegacyUntrackedPayment,
  ensureRampPaymentPosted,
  preserveStagedPaymentExchangeRate,
  type RampBillPaymentDependencies,
  rampBillRoundingTarget,
  rampPaymentDate,
  syncRampBillPayment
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

describe("card-paid Ramp bills", () => {
  // Every case here returns before the database or Ramp is read.
  const deps = (
    overrides: Partial<RampBillPaymentDependencies> = {}
  ): RampBillPaymentDependencies =>
    ({
      companyId: "co",
      baseCurrency: "USD",
      statementBankAccountId: "bank",
      card: { accountId: "card" },
      ...overrides
    }) as RampBillPaymentDependencies;
  const bill = { id: "bill-1" };
  const cardPayment = (transactionIds: string[] | null) => ({
    id: "bp-1",
    payment_method: "CARD",
    details: { transaction_ids: transactionIds }
  });

  it("reports a card account that cannot pay a bill", async () => {
    await expect(
      syncRampBillPayment(
        deps({ card: { error: "Not a Credit Card account" } }),
        bill,
        cardPayment(["tx-1"])
      )
    ).resolves.toEqual({
      fail: { id: "bp-1", message: "Not a Credit Card account" }
    });
  });

  it.each([[null], [[]]])(
    "fails a card payment with no matched transaction (%j)",
    async (transactionIds) => {
      await expect(
        syncRampBillPayment(deps(), bill, cardPayment(transactionIds))
      ).resolves.toEqual({
        fail: {
          id: "bp-1",
          message: "Ramp has matched no card transaction to this bill payment"
        }
      });
    }
  );

  it("needs the statement bank account only for a bank rail", async () => {
    await expect(
      syncRampBillPayment(deps({ statementBankAccountId: null }), bill, {
        id: "bp-2",
        payment_method: "ACH"
      })
    ).resolves.toEqual({
      fail: {
        id: "bp-2",
        message: "Set the Ramp statement bank account to sync bank-paid bills"
      }
    });
  });
});

describe("rampBillRoundingTarget", () => {
  const usd = (total: number, open: number, paid: number) =>
    rampBillRoundingTarget({ total, open, paid, decimals: 2 });

  it("moves the invoice to what the card was charged, a cent either way", () => {
    // 13 x 5.81 + 5.29 tax + 12.64 freight; the supplier charged 93.47.
    expect(usd(93.46, 93.46, 93.47)).toBe(93.47);
    expect(usd(93.46, 93.46, 93.45)).toBe(93.45);
  });

  it("moves only the open part of a partly settled invoice", () => {
    expect(usd(100, 40, 40.01)).toBe(100.01);
  });

  it("leaves an exact payment and a larger gap alone", () => {
    expect(usd(93.46, 93.46, 93.46)).toBeNull();
    expect(usd(93.46, 93.46, 93.52)).toBeNull();
    expect(usd(93.46, 93.46, 46.73)).toBeNull();
  });

  it("never adjusts an invoice with nothing open", () => {
    expect(usd(93.46, 0, 0.03)).toBeNull();
  });

  it("counts the gap in the currency's own minor units", () => {
    const jpy = (paid: number) =>
      rampBillRoundingTarget({ total: 1000, open: 1000, paid, decimals: 0 });
    expect(jpy(1005)).toBe(1005);
    expect(jpy(1006)).toBeNull();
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

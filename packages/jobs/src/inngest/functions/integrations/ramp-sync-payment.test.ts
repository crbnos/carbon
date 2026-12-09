// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { KyselyDatabase } from "@carbon/database/client";
import type { PaymentRequestRow } from "@carbon/database/payment-requests";
import {
  type CompiledQuery,
  type DatabaseConnection,
  type Driver,
  Kysely,
  PostgresAdapter,
  PostgresIntrospector,
  PostgresQueryCompiler
} from "kysely";
import { describe, expect, it } from "vitest";
import {
  assertNoLegacyUntrackedPayment,
  ensureRampPaymentPosted,
  finishedRampBillPayment,
  groupRampBillsByPayment,
  loadRampBillPaymentPageState,
  preserveStagedPaymentExchangeRate,
  type RampBillPaymentDependencies,
  rampPaymentDate,
  splitRampBatchPayment,
  syncRampBatchPayment,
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

/** A Kysely handle that records each query and answers with canned rows. */
function recordingDb(answers: unknown[][]) {
  const queries: CompiledQuery[] = [];
  const connection: DatabaseConnection = {
    executeQuery: async (query) => {
      queries.push(query);
      return { rows: (answers.shift() ?? []) as never[] };
    },
    streamQuery: () => {
      throw new Error("not used");
    }
  };
  const done = async () => undefined;
  const driver: Driver = {
    init: done,
    acquireConnection: async () => connection,
    beginTransaction: done,
    commitTransaction: done,
    rollbackTransaction: done,
    releaseConnection: done,
    destroy: done
  };
  const db = new Kysely<KyselyDatabase>({
    dialect: {
      createAdapter: () => new PostgresAdapter(),
      createDriver: () => driver,
      createIntrospector: (kysely) => new PostgresIntrospector(kysely),
      createQueryCompiler: () => new PostgresQueryCompiler()
    }
  });
  return { db, queries };
}

describe("loadRampBillPaymentPageState", () => {
  it("reads a page in two company-scoped queries and keeps only Posted payments", async () => {
    const { db, queries } = recordingDb([
      [
        { entityType: "bill", entityId: "inv-1", externalId: "bill-1" },
        { entityType: "payment", entityId: "pay-1", externalId: "rp-1" },
        { entityType: "payment", entityId: "pay-2:x", externalId: "rp-2" }
      ],
      [{ id: "pay-1" }]
    ]);
    const state = await loadRampBillPaymentPageState(db, "c1", {
      billIds: ["bill-1", "bill-1", "bill-2"],
      paymentIds: ["rp-1", "rp-2"]
    });

    expect(state.invoiceIds).toEqual(new Map([["bill-1", "inv-1"]]));
    // pay-2 is mapped but not Posted, so it still goes through staging.
    expect(state.postedPaymentIds).toEqual(new Map([["rp-1", "pay-1"]]));
    expect(queries).toHaveLength(2);
    expect(queries[0]!.parameters).toEqual([
      "ramp",
      "c1",
      "payment",
      "rp-1",
      "rp-2",
      "bill",
      "bill-1",
      "bill-2"
    ]);
    expect(queries[1]!.sql).toContain('"status" = $');
    expect(queries[1]!.parameters).toEqual(["pay-1", "pay-2", "c1", "Posted"]);
  });

  it("skips the payment read when nothing on the page is mapped", async () => {
    const { db, queries } = recordingDb([[]]);
    const state = await loadRampBillPaymentPageState(db, "c1", {
      billIds: ["bill-1"],
      paymentIds: ["rp-1"]
    });
    expect(state.postedPaymentIds.size).toBe(0);
    expect(queries).toHaveLength(1);
  });

  it("queries nothing for an empty page", async () => {
    const { db, queries } = recordingDb([]);
    await loadRampBillPaymentPageState(db, "c1", {
      billIds: [],
      paymentIds: []
    });
    expect(queries).toHaveLength(0);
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

  const deps = (
    overrides: Partial<RampBillPaymentDependencies> = {}
  ): RampBillPaymentDependencies =>
    ({
      companyId: "co",
      baseCurrency: "USD",
      statementBankAccountId: "bank",
      card: { accountId: "card" },
      getMappedInvoiceId: async (id: string) => `inv-${id}`,
      ...overrides
    }) as RampBillPaymentDependencies;
  const ach = { id: "ach-1", payment_method: "ACH" };

  // These cases return before the database is read.
  it("fails the whole payment, once, when one of its bills is unmapped", async () => {
    const result = await syncRampBatchPayment(
      deps({
        getMappedInvoiceId: async (id) => (id === "b2" ? null : `inv-${id}`)
      }),
      [
        { bill: { id: "b1", payment: ach } },
        { bill: { id: "b2", invoice_number: "12739962", payment: ach } }
      ]
    );
    expect(result).toEqual({
      fail: {
        id: "ach-1",
        message:
          "Bill 12739962 was never synced to Carbon — sync the bill first"
      }
    });
  });

  it("refuses a deposit request paid together with other bills", async () => {
    const result = await syncRampBatchPayment(deps(), [
      { bill: { id: "b1", payment: ach } },
      {
        bill: { id: "b2", payment: ach },
        request: { id: "req", purchaseOrderId: "po" } as PaymentRequestRow
      }
    ]);
    expect(result).toEqual({
      fail: { id: "ach-1", message: expect.stringContaining("deposit request") }
    });
  });

  it("refuses two bills that map to one invoice", async () => {
    const result = await syncRampBatchPayment(
      deps({ getMappedInvoiceId: async () => "inv-1" }),
      [
        { bill: { id: "b1", payment: ach } },
        { bill: { id: "b2", payment: ach } }
      ]
    );
    expect(result).toEqual({
      fail: {
        id: "ach-1",
        message: expect.stringContaining("one Carbon invoice")
      }
    });
  });
});

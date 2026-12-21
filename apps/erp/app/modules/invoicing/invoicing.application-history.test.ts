// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  type InvoiceSettlementRow,
  type MemoSettlementRow,
  invoiceSettlementsBySource,
  memoApplicationsFrom
} from "./invoicing.service";

// Which company's history is read is in
// `tests/integration/invoicing/invoice-settlements.test.ts`.

type Payment = NonNullable<InvoiceSettlementRow["payment"]>;
type Memo = NonNullable<InvoiceSettlementRow["memo"]>;

const payment = (
  id = "cash",
  status: Payment["status"] = "Posted"
): Payment => ({
  id,
  paymentId: `PAY-${id}`,
  status,
  paymentDate: "2026-09-09",
  currencyCode: "USD"
});

const memo = (id = "memo", status: Memo["status"] = "Posted"): Memo => ({
  id,
  memoId: `MEMO-${id}`,
  status,
  postingDate: "2026-09-09",
  memoDate: "2026-09-09",
  currencyCode: "USD",
  direction: "Credit"
});

const settlement = (
  n: number,
  overrides: Partial<InvoiceSettlementRow> = {}
): InvoiceSettlementRow => ({
  id: `application-${n}`,
  paymentId: "cash",
  memoId: null,
  appliedViaPaymentId: null,
  sourceAmount: 1,
  appliedAmount: 1,
  discountAmount: 0,
  writeOffAmount: 0,
  fxGainLossAmount: 0,
  targetExchangeRate: 1,
  sourceExchangeRate: 1,
  appliedDate: "2026-09-09",
  payment: payment(),
  memo: null,
  appliedViaPayment: null,
  ...overrides
});

const viaMemo = (n: number, via: string | null, status = "Posted") =>
  settlement(n, {
    paymentId: null,
    payment: null,
    memoId: "memo",
    memo: memo(),
    appliedViaPaymentId: via,
    appliedViaPayment: via ? { status } : null
  });

describe("an invoice's application history", () => {
  it("shows a source's allocations as one row with their totals", () => {
    expect(
      invoiceSettlementsBySource([settlement(0), settlement(1), settlement(2)])
    ).toEqual([
      {
        id: "application-0",
        sourceAmount: 3,
        appliedAmount: 3,
        discountAmount: 0,
        writeOffAmount: 0,
        fxGainLossAmount: 0,
        targetExchangeRate: 1,
        sourceExchangeRate: 1,
        appliedDate: "2026-09-09",
        source: {
          type: "payment",
          id: "cash",
          readableId: "PAY-cash",
          status: "Posted",
          date: "2026-09-09",
          currencyCode: "USD"
        },
        pending: false
      }
    ]);
  });

  it("rounds the fractional principal it adds up", () => {
    // 0.1 + 0.2 is 0.30000000000000004 in floating point.
    const [row] = invoiceSettlementsBySource(
      [0.1, 0.2].map((amount, n) =>
        settlement(n, { sourceAmount: amount, appliedAmount: amount })
      )
    );
    expect([row?.sourceAmount, row?.appliedAmount]).toEqual([0.3, 0.3]);
  });

  it("shows posted cash, posted memos and memos applied through a posted payment, and marks a Draft payment's as pending", () => {
    const statuses = ["Posted", "Draft", "Voided"] as const;
    const rows = invoiceSettlementsBySource([
      settlement(0),
      ...statuses.map((status, n) =>
        settlement(n + 1, {
          paymentId: `via-${status}`,
          payment: payment(`via-${status}`, status)
        })
      ),
      viaMemo(4, null),
      ...statuses.map((status, n) => viaMemo(n + 5, `via-${status}`, status)),
      settlement(8, {
        paymentId: null,
        payment: null,
        memoId: "draft-memo",
        memo: memo("draft-memo", "Draft")
      })
    ]);

    expect(
      rows.map((row) => [
        row.source.type,
        row.source.id,
        row.appliedAmount,
        row.pending
      ])
    ).toEqual([
      ["payment", "cash", 1, false],
      ["payment", "via-Posted", 1, false],
      ["payment", "via-Draft", 1, true],
      ["memo", "memo", 2, false],
      ["memo", "memo", 1, true]
    ]);
  });
});

const memoSettlement = (
  n: number,
  overrides: Partial<MemoSettlementRow> = {}
): MemoSettlementRow => ({
  id: `memo-application-${n}`,
  appliedAmount: 1,
  appliedDate: "2026-09-09",
  appliedViaPaymentId: null,
  targetSalesInvoiceId: null,
  targetPurchaseInvoiceId: null,
  targetMemoId: null,
  targetReimbursementId: null,
  salesInvoice: null,
  purchaseInvoice: null,
  targetMemo: null,
  targetReimbursement: null,
  ...overrides
});

describe("where a memo was applied", () => {
  it("names every kind of target", () => {
    const applications = memoApplicationsFrom(
      [
        memoSettlement(0, {
          targetSalesInvoiceId: "invoice",
          salesInvoice: { invoiceId: "AR-1" }
        }),
        memoSettlement(1, {
          targetPurchaseInvoiceId: "ap-invoice",
          purchaseInvoice: { invoiceId: "AP-1" }
        }),
        memoSettlement(2, {
          targetMemoId: "other-memo",
          targetMemo: { memoId: "MEMO-2" }
        }),
        memoSettlement(3, {
          targetReimbursementId: "reimb",
          targetReimbursement: { reimbursementId: "REIMB-1" }
        })
      ],
      new Set()
    );

    expect(applications.map((row) => row.target)).toEqual([
      { type: "salesInvoice", id: "invoice", readableId: "AR-1" },
      { type: "purchaseInvoice", id: "ap-invoice", readableId: "AP-1" },
      { type: "memo", id: "other-memo", readableId: "MEMO-2" },
      { type: "reimbursement", id: "reimb", readableId: "REIMB-1" }
    ]);
  });

  it("leaves out a credit staged on a payment that has not posted", () => {
    const applications = memoApplicationsFrom(
      ["posted", "draft"].map((via, n) =>
        memoSettlement(n, {
          appliedViaPaymentId: via,
          targetSalesInvoiceId: "invoice"
        })
      ),
      new Set(["posted"])
    );

    expect(applications).toEqual([
      {
        id: "memo-application-0",
        appliedAmount: 1,
        appliedDate: "2026-09-09",
        target: { type: "salesInvoice", id: "invoice", readableId: "invoice" }
      }
    ]);
  });
});

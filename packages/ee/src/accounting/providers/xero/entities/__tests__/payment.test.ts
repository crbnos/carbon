// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  getXeroBillPaymentSyncEntityId,
  getXeroPaymentDate,
  getXeroPaymentSyncEntityId,
  normalizeXeroPayment,
  parseXeroPaymentSyncEntityId
} from "../payment";

describe("composite payment sync entity id (Xero)", () => {
  it("round-trips invoice + payment ids as a prefix-less AR id", () => {
    const entityId = getXeroPaymentSyncEntityId("inv-remote-1", "pay-1");
    expect(entityId).toBe("inv-remote-1:pay-1");
    expect(parseXeroPaymentSyncEntityId(entityId)).toEqual({
      family: "ar",
      documentRemoteId: "inv-remote-1",
      paymentRemoteId: "pay-1"
    });
  });

  it("round-trips bill + payment ids as a `bill:`-prefixed AP id", () => {
    const entityId = getXeroBillPaymentSyncEntityId("bill-remote-1", "pay-2");
    expect(entityId).toBe("bill:bill-remote-1:pay-2");
    expect(parseXeroPaymentSyncEntityId(entityId)).toEqual({
      family: "ap",
      documentRemoteId: "bill-remote-1",
      paymentRemoteId: "pay-2"
    });
  });

  it("throws on malformed ids (both families)", () => {
    expect(() => parseXeroPaymentSyncEntityId("no-separator")).toThrow(
      /Invalid Xero payment sync entity id/
    );
    expect(() => parseXeroPaymentSyncEntityId(":pay-1")).toThrow(
      /Invalid Xero payment sync entity id/
    );
    expect(() => parseXeroPaymentSyncEntityId("inv-1:")).toThrow(
      /Invalid Xero payment sync entity id/
    );
    expect(() => parseXeroPaymentSyncEntityId("bill:no-separator")).toThrow(
      /Invalid Xero payment sync entity id/
    );
  });
});

describe("getXeroPaymentDate", () => {
  it("takes the YYYY-MM-DD part of a plain date", () => {
    expect(getXeroPaymentDate("2026-08-01")).toBe("2026-08-01");
    expect(getXeroPaymentDate("2026-08-01T00:00:00")).toBe("2026-08-01");
  });

  it("parses a serialized .NET date defensively", () => {
    // 2026-08-01T00:00:00Z = 1785542400000 ms
    expect(getXeroPaymentDate("/Date(1785542400000+0000)/")).toBe("2026-08-01");
  });
});

describe("normalizeXeroPayment", () => {
  it("normalizes an ACCPAY (bill) payment to a settled AP NormalizedPayment", () => {
    const normalized = normalizeXeroPayment(
      {
        PaymentID: "pay-1",
        Amount: 500,
        Date: "2026-08-01",
        Status: "AUTHORISED",
        PaymentType: "ACCPAYPAYMENT",
        Invoice: {
          InvoiceID: "bill-remote-1",
          Type: "ACCPAY",
          CurrencyCode: "USD"
        },
        UpdatedDateUTC: "/Date(1785542400000+0000)/"
      },
      "bill:bill-remote-1:pay-1"
    );

    expect(normalized).toEqual({
      family: "ap",
      documentRemoteId: "bill-remote-1",
      paymentRemoteId: "pay-1",
      amount: 500,
      currencyCode: "USD",
      exchangeRate: null,
      paidDate: "2026-08-01",
      reference: "pay-1",
      status: "settled"
    });
  });

  it("normalizes an ACCREC (sales invoice) payment to a settled AR NormalizedPayment", () => {
    const normalized = normalizeXeroPayment(
      {
        PaymentID: "pay-2",
        Amount: 125,
        Date: "2026-07-15T00:00:00",
        Status: "AUTHORISED",
        PaymentType: "ACCRECPAYMENT",
        CurrencyRate: 1.1,
        Invoice: {
          InvoiceID: "inv-remote-1",
          Type: "ACCREC",
          CurrencyCode: "EUR"
        },
        UpdatedDateUTC: "/Date(1785542400000+0000)/"
      },
      "inv-remote-1:pay-2"
    );

    expect(normalized).toEqual({
      family: "ar",
      documentRemoteId: "inv-remote-1",
      paymentRemoteId: "pay-2",
      amount: 125,
      currencyCode: "EUR",
      exchangeRate: 1.1,
      paidDate: "2026-07-15",
      reference: "pay-2",
      status: "settled"
    });
  });

  it("maps a DELETED payment to void (the reverse path)", () => {
    const normalized = normalizeXeroPayment(
      {
        PaymentID: "pay-3",
        Amount: 500,
        Date: "2026-08-02",
        Status: "DELETED",
        Invoice: { InvoiceID: "bill-remote-1", Type: "ACCPAY" },
        UpdatedDateUTC: "/Date(1785628800000+0000)/"
      },
      "bill:bill-remote-1:pay-3"
    );
    expect(normalized.status).toBe("void");
    expect(normalized.family).toBe("ap");
    expect(normalized.documentRemoteId).toBe("bill-remote-1");
  });

  it("carries a partial-payment amount through unchanged", () => {
    const normalized = normalizeXeroPayment(
      {
        PaymentID: "pay-4",
        Amount: 40,
        Date: "2026-08-03",
        Status: "AUTHORISED",
        Invoice: { InvoiceID: "inv-remote-1", Type: "ACCREC" },
        UpdatedDateUTC: "/Date(1785715200000+0000)/"
      },
      "inv-remote-1:pay-4"
    );
    expect(normalized.amount).toBe(40);
    expect(normalized.currencyCode).toBeNull();
    expect(normalized.exchangeRate).toBeNull();
  });
});

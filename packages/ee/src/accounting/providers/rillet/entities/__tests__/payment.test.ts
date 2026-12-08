// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { Rillet } from "../../models";
import {
  getRilletBillPaymentSyncEntityId,
  getRilletPaymentAmount,
  getRilletPaymentCurrency,
  getRilletPaymentSyncEntityId,
  mapRilletPaymentToLocal,
  normalizeRilletPayment,
  parseRilletPaymentSyncEntityId
} from "../payment";

describe("composite payment sync entity id", () => {
  it("round-trips invoice + payment ids as a prefix-less AR id", () => {
    const entityId = getRilletPaymentSyncEntityId(
      "0b9f9c1e-9f10-4c8e-8f2c-1a2b3c4d5e6f",
      "7c8d9e0f-1a2b-3c4d-5e6f-7a8b9c0d1e2f"
    );

    expect(entityId).toBe(
      "0b9f9c1e-9f10-4c8e-8f2c-1a2b3c4d5e6f:7c8d9e0f-1a2b-3c4d-5e6f-7a8b9c0d1e2f"
    );
    expect(parseRilletPaymentSyncEntityId(entityId)).toEqual({
      family: "ar",
      kind: "invoice",
      documentRemoteId: "0b9f9c1e-9f10-4c8e-8f2c-1a2b3c4d5e6f",
      paymentRemoteId: "7c8d9e0f-1a2b-3c4d-5e6f-7a8b9c0d1e2f"
    });
  });

  it("round-trips bill + payment ids as a `bill:`-prefixed AP id", () => {
    const entityId = getRilletBillPaymentSyncEntityId(
      "1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d",
      "9f8e7d6c-5b4a-3210-fedc-ba9876543210"
    );

    expect(entityId).toBe(
      "bill:1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d:9f8e7d6c-5b4a-3210-fedc-ba9876543210"
    );
    expect(parseRilletPaymentSyncEntityId(entityId)).toEqual({
      family: "ap",
      kind: "bill",
      documentRemoteId: "1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d",
      paymentRemoteId: "9f8e7d6c-5b4a-3210-fedc-ba9876543210"
    });
  });

  it("does not confuse a plain AR id with the `bill:` prefix", () => {
    // An AR invoice id never starts with "bill:" (Rillet ids are uuids), but
    // guard the discriminator anyway.
    expect(parseRilletPaymentSyncEntityId("inv-1:pay-1").family).toBe("ar");
  });

  it("throws on malformed ids (both families)", () => {
    expect(() => parseRilletPaymentSyncEntityId("no-separator")).toThrow(
      /Invalid Rillet payment sync entity id/
    );
    expect(() => parseRilletPaymentSyncEntityId(":pay-1")).toThrow(
      /Invalid Rillet payment sync entity id/
    );
    expect(() => parseRilletPaymentSyncEntityId("inv-1:")).toThrow(
      /Invalid Rillet payment sync entity id/
    );
    // "bill:" prefix with no separator in the remainder
    expect(() => parseRilletPaymentSyncEntityId("bill:no-separator")).toThrow(
      /Invalid Rillet payment sync entity id/
    );
    expect(() => parseRilletPaymentSyncEntityId("bill:b-1:")).toThrow(
      /Invalid Rillet payment sync entity id/
    );
  });
});

describe("mapRilletPaymentToLocal", () => {
  it("normalizes the list-endpoint shape (nested amount, date)", () => {
    const remote = Rillet.InvoicePaymentSchema.parse({
      id: "pay-1",
      status: "SUCCESSFUL",
      invoice_id: "inv-1",
      amount: { amount: "125.00", currency: "USD" },
      date: "2026-07-15",
      account_code: "1000",
      updated_at: "2026-07-15T10:00:00Z"
    });

    expect(mapRilletPaymentToLocal(remote)).toEqual({
      paymentRemoteId: "pay-1",
      invoiceRemoteId: "inv-1",
      amount: 125,
      currencyCode: "USD",
      date: "2026-07-15",
      status: "SUCCESSFUL",
      updatedAt: "2026-07-15T10:00:00Z"
    });
  });

  it("normalizes the webhook shape (flat amount + currency, payment_date, webhook-only statuses)", () => {
    const remote = Rillet.InvoicePaymentSchema.parse({
      id: "pay-2",
      status: "CLEARED",
      invoice_id: "inv-1",
      amount: 99.5,
      currency: "EUR",
      payment_date: "2026-07-16",
      cash_account_code: "1000",
      created_at: "2026-07-16T08:00:00Z",
      updated_at: "2026-07-16T09:00:00Z"
    });

    expect(mapRilletPaymentToLocal(remote)).toEqual({
      paymentRemoteId: "pay-2",
      invoiceRemoteId: "inv-1",
      amount: 99.5,
      currencyCode: "EUR",
      date: "2026-07-16",
      status: "CLEARED",
      updatedAt: "2026-07-16T09:00:00Z"
    });
  });

  it("passes FAILED through and defaults amount/currency when absent", () => {
    const local = mapRilletPaymentToLocal({
      id: "pay-3",
      status: "FAILED",
      updated_at: "2026-07-17T00:00:00Z"
    });

    expect(local.status).toBe("FAILED");
    expect(local.amount).toBe(0);
    expect(local.currencyCode).toBeNull();
    // No date fields → falls back to updated_at's date part
    expect(local.date).toBe("2026-07-17");
    // invoice_id absent → invoiceRemoteId omitted (completed from the
    // composite entity id in upsertLocal)
    expect(local.invoiceRemoteId).toBeUndefined();
  });

  it("accepts every status of both wire shapes (union schema)", () => {
    for (const status of [
      "SUCCESSFUL",
      "FAILED",
      "UNCLEARED",
      "CLEARED",
      "RECONCILED"
    ]) {
      expect(
        Rillet.InvoicePaymentSchema.parse({ id: "pay-x", status }).status
      ).toBe(status);
    }
    expect(() =>
      Rillet.InvoicePaymentSchema.parse({ id: "pay-x", status: "PENDING" })
    ).toThrow();
  });
});

describe("amount/currency normalization helpers", () => {
  it("reads nested, string and numeric amounts", () => {
    expect(
      getRilletPaymentAmount({
        id: "p",
        status: "SUCCESSFUL",
        amount: { amount: "10.50", currency: "USD" }
      })
    ).toBe(10.5);
    expect(
      getRilletPaymentAmount({ id: "p", status: "SUCCESSFUL", amount: "7.25" })
    ).toBe(7.25);
    expect(
      getRilletPaymentAmount({ id: "p", status: "SUCCESSFUL", amount: 3 })
    ).toBe(3);
    expect(getRilletPaymentAmount({ id: "p", status: "SUCCESSFUL" })).toBe(0);
  });

  it("prefers the nested currency, then the flat field", () => {
    expect(
      getRilletPaymentCurrency({
        id: "p",
        status: "SUCCESSFUL",
        amount: { amount: "10.50", currency: "USD" },
        currency: "EUR"
      })
    ).toBe("USD");
    expect(
      getRilletPaymentCurrency({
        id: "p",
        status: "SUCCESSFUL",
        amount: 10.5,
        currency: "EUR"
      })
    ).toBe("EUR");
    expect(
      getRilletPaymentCurrency({ id: "p", status: "SUCCESSFUL" })
    ).toBeNull();
  });
});

describe("normalizeRilletPayment", () => {
  it("normalizes a SUCCESSFUL invoice payment to a settled AR NormalizedPayment", () => {
    const normalized = normalizeRilletPayment(
      {
        id: "pay-1",
        status: "SUCCESSFUL",
        amount: { amount: "125.00", currency: "USD" },
        date: "2026-07-15",
        updated_at: "2026-07-15T10:00:00Z"
      },
      "inv-1:pay-1"
    );

    expect(normalized).toEqual({
      family: "ar",
      documentRemoteId: "inv-1",
      paymentRemoteId: "pay-1",
      amount: 125,
      currencyCode: "USD",
      exchangeRate: null,
      paidDate: "2026-07-15",
      reference: "pay-1",
      status: "settled"
    });
  });

  it("marks a FAILED payment as failed (the void path)", () => {
    const normalized = normalizeRilletPayment(
      { id: "pay-2", status: "FAILED", updated_at: "2026-07-17T00:00:00Z" },
      "inv-1:pay-2"
    );
    expect(normalized.status).toBe("failed");
    expect(normalized.family).toBe("ar");
    expect(normalized.documentRemoteId).toBe("inv-1");
  });

  it("normalizes a bill payment (bill: id) to a settled AP NormalizedPayment", () => {
    const normalized = normalizeRilletPayment(
      {
        id: "bp-1",
        status: "SUCCESSFUL",
        bill_id: "bill-remote-1",
        amount: { amount: "500.00", currency: "USD" },
        date: "2026-08-01",
        updated_at: "2026-08-01T10:00:00Z"
      },
      "bill:bill-remote-1:bp-1"
    );

    expect(normalized).toEqual({
      family: "ap",
      documentRemoteId: "bill-remote-1",
      paymentRemoteId: "bp-1",
      amount: 500,
      currencyCode: "USD",
      exchangeRate: null,
      paidDate: "2026-08-01",
      reference: "bp-1",
      status: "settled"
    });
  });

  it("marks a FAILED bill payment as failed (AP void path)", () => {
    const normalized = normalizeRilletPayment(
      {
        id: "bp-2",
        status: "FAILED",
        bill_id: "bill-remote-1",
        payment_date: "2026-08-02",
        updated_at: "2026-08-02T00:00:00Z"
      },
      "bill:bill-remote-1:bp-2"
    );
    expect(normalized.family).toBe("ap");
    expect(normalized.status).toBe("failed");
    expect(normalized.documentRemoteId).toBe("bill-remote-1");
    expect(normalized.paidDate).toBe("2026-08-02");
  });
});

// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { RampBillSchema, RampIntegrationMetadataSchema } from "../models";

// Minimal oauth2 credentials — the shape a fresh "Connect to Ramp" install stores.
const credentials = {
  type: "oauth2" as const,
  accessToken: "token"
};

describe("RampIntegrationMetadataSchema — flat sync flags → runtime sync", () => {
  it('disables only the family whose flat flag is the string "false"', () => {
    const parsed = RampIntegrationMetadataSchema.parse({
      credentials,
      pushInvoices: "false",
      pushPurchaseOrders: "true"
    });
    expect(parsed.sync.pushInvoices).toBe(false);
    expect(parsed.sync.pushPurchaseOrders).toBe(true);
    // Unspecified families stay on.
    expect(parsed.sync.pullTransactions).toBe(true);
  });

  // They came after companies had installed Ramp, so theirs must not change.
  it.each([
    [undefined, false],
    ["", false],
    ["false", false],
    ["true", true],
    [true, true]
  ])("sends files only when turned on: %j is %s", (stored, sent) => {
    const parsed = RampIntegrationMetadataSchema.parse({
      credentials,
      pushInvoiceFiles: stored,
      pushPurchaseOrderFiles: stored
    });
    expect(parsed.sync.pushInvoiceFiles).toBe(sent);
    expect(parsed.sync.pushPurchaseOrderFiles).toBe(sent);
  });

  it("treats a boolean false the same as the string (defensive)", () => {
    const parsed = RampIntegrationMetadataSchema.parse({
      credentials,
      pullBills: false
    });
    expect(parsed.sync.pullBills).toBe(false);
  });

  it("keeps the push-only switches off when nothing is stored for them", () => {
    const parsed = RampIntegrationMetadataSchema.parse({
      credentials,
      syncMode: "push-only"
    });
    expect(parsed.sync).toMatchObject({
      pullOrderBills: false,
      pushBillAdjustments: false,
      pullPaidBills: false,
      pullVendors: false,
      pullOrderCardReceipts: false
    });
  });

  it("turns a push-only switch on only for a stored true", () => {
    const parsed = RampIntegrationMetadataSchema.parse({
      credentials,
      pullOrderBills: "true",
      pullPaidBills: true,
      pullVendors: "false",
      pushBillAdjustments: "yes",
      pullOrderCardReceipts: "true"
    });
    expect(parsed.sync).toMatchObject({
      pullOrderBills: true,
      pullPaidBills: true,
      pullVendors: false,
      pushBillAdjustments: false,
      pullOrderCardReceipts: true
    });
  });
});

describe("RampBillSchema", () => {
  // The payment Ramp returns for a bill deleted in Ramp after its import.
  const archived = {
    id: "bill-1",
    archived_at: "2026-12-17T18:05:00Z",
    payment: {
      id: null,
      payment_method: "PAID_MANUALLY",
      amount: {
        amount: 11000,
        currency_code: "USD",
        minor_unit_conversion_rate: 100
      },
      effective_date: null,
      payment_date: null,
      trace_id: null,
      details: {
        manual_payment_method: null,
        schema_type: "ManualPaymentDetailsSchema"
      }
    }
  };

  it("reads a deleted bill whose payment id is null", () => {
    const bill = RampBillSchema.parse(archived);
    expect(bill.archived_at).toBe("2026-12-17T18:05:00Z");
    expect(bill.payment?.id).toBeNull();
  });
});

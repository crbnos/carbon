// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { RampIntegrationMetadataSchema } from "../models";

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
      pullVendors: false
    });
  });

  it("turns a push-only switch on only for a stored true", () => {
    const parsed = RampIntegrationMetadataSchema.parse({
      credentials,
      pullOrderBills: "true",
      pullPaidBills: true,
      pullVendors: "false",
      pushBillAdjustments: "yes"
    });
    expect(parsed.sync).toMatchObject({
      pullOrderBills: true,
      pullPaidBills: true,
      pullVendors: false,
      pushBillAdjustments: false
    });
  });
});

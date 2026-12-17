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
});

// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { resolveRampCapabilities } from "../modes";

// A bill adjustment corrects the booking Ramp made in the accounting system.
// Sent to a ledger Ramp does not book into, it would correct a bill that is
// not there.
function adjusts(
  overrides: Record<string, unknown>,
  context?: { accountingIntegrationId?: string }
) {
  const capabilities = resolveRampCapabilities(
    { syncMode: "push-only", pushBillAdjustments: true, ...overrides },
    context
  );
  return capabilities.adjustedLedgerFamilies ?? [];
}

describe("resolveRampCapabilities", () => {
  it("adjusts payables when the accounting integration holds Ramp's connection", () => {
    expect(
      adjusts(
        { accountingConnectionProvider: "QuickBooks Online" },
        { accountingIntegrationId: "quickbooks" }
      )
    ).toEqual(["ap"]);
  });

  it("adjusts nothing when another system holds Ramp's connection", () => {
    expect(
      adjusts(
        { accountingConnectionProvider: "Xero" },
        { accountingIntegrationId: "quickbooks" }
      )
    ).toEqual([]);
  });

  it("keeps adjusting on an install that has not read the holder", () => {
    expect(adjusts({}, { accountingIntegrationId: "quickbooks" })).toEqual([
      "ap"
    ]);
  });

  it("lets the switch alone decide when no company context is given", () => {
    expect(adjusts({ accountingConnectionProvider: "Xero" })).toEqual(["ap"]);
  });

  it("adjusts nothing with the switch off", () => {
    expect(
      adjusts(
        {
          accountingConnectionProvider: "QuickBooks Online",
          pushBillAdjustments: false
        },
        { accountingIntegrationId: "quickbooks" }
      )
    ).toEqual([]);
  });
});

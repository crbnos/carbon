// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it, vi } from "vitest";

// The ONE stub, and it is the real external boundary: importing `@carbon/auth`
// validates the whole server env at module load (INNGEST_SIGNING_KEY et al), which
// a unit test has no business booting. Everything below runs real — the actual
// descriptor, the actual mode profiles, the actual zod schema.
vi.mock("@carbon/auth", () => ({ RAMP_CLIENT_ID: "test-client-id" }));
// `@carbon/react`'s barrel reaches components that use Lingui macros, which
// cannot run uncompiled. The descriptor only imports it for the
// setup-instructions JSX, which nothing here renders.
vi.mock("@carbon/react", () => ({
  Copy: () => null,
  Input: () => null,
  InputGroup: () => null,
  InputRightElement: () => null
}));

import { resolveCapabilities } from "../sync/capabilities";
import type { IntegrationSetting } from "../types";
import { Ramp } from "./config";
import { RAMP_MODE_PROFILES } from "./lib/modes";

/**
 * Which settings each install mode offers.
 *
 * The form derives this itself (`IntegrationSetting.availableWhen`), so these
 * assertions are about the DECLARATION: a new GL-account setting added without a
 * gate would be offered to a push-only install, promising posting Carbon must not
 * do; a gate added to an outbound toggle would hide the only controls push-only
 * has. Both are silent in the UI and neither is a type error.
 */

function offeredSettings(mode: keyof typeof RAMP_MODE_PROFILES): string[] {
  const capabilities = resolveCapabilities(
    RAMP_MODE_PROFILES[mode].capabilities
  );
  return (Ramp.settings as IntegrationSetting[])
    .filter((setting) => setting.availableWhen?.(capabilities) !== false)
    .map((setting) => setting.name);
}

function offeredSwitches(
  mode: keyof typeof RAMP_MODE_PROFILES
): Record<string, string | undefined> {
  const capabilities = resolveCapabilities(
    RAMP_MODE_PROFILES[mode].capabilities
  );
  return Object.fromEntries(
    (Ramp.settings as IntegrationSetting[])
      .filter(
        (setting) =>
          setting.type === "switch" &&
          setting.availableWhen?.(capabilities) !== false
      )
      .map((setting) => [setting.name, setting.value as string | undefined])
  );
}

describe("Ramp settings by install mode", () => {
  it("offers the account mapping, the inbound pulls and the outbound pushes in provider mode", () => {
    expect(offeredSettings("provider")).toEqual([
      "entityId",
      "cardLiabilityAccountId",
      "statementBankAccountId",
      "cashbackIncomeAccountId",
      "reimbursementBankAccountId",
      "pullTransactions",
      "pullBills",
      "pullReimbursements",
      "pushPurchaseOrders",
      "pushInvoices",
      "pushInvoiceFiles",
      "pushPurchaseOrderFiles"
    ]);
  });

  it("offers the entity scope, the outbound pushes and its own settings in push-only mode", () => {
    expect(offeredSettings("push-only")).toEqual([
      "entityId",
      "billPaymentBankAccountId",
      "billPaymentCardAccountId",
      "pushPurchaseOrders",
      "pushInvoices",
      "pushInvoiceFiles",
      "pushPurchaseOrderFiles",
      "pullOrderBills",
      "pushBillAdjustments",
      "pullBills",
      "pullPaidBills",
      "pullOrderCardReceipts",
      "pullVendors"
    ]);
  });

  it("shows the push-only switches as off until someone turns them on, but bill payments as on", () => {
    // Bill payments ran in push-only before the switch was shown, and an
    // install with no stored value still reads them as on (`readRampSyncGate`).
    expect(offeredSwitches("push-only")).toEqual({
      pushPurchaseOrders: "true",
      pushInvoices: "true",
      pushInvoiceFiles: "false",
      pushPurchaseOrderFiles: "false",
      pullOrderBills: "false",
      pushBillAdjustments: "false",
      pullBills: "true",
      pullPaidBills: "false",
      pullOrderCardReceipts: "false",
      pullVendors: "false"
    });
  });

  it.each(["pushInvoiceFiles", "pushPurchaseOrderFiles"])(
    "shows %s as off to an install that never chose",
    (name) => {
      const setting = (Ramp.settings as IntegrationSetting[]).find(
        (candidate) => candidate.name === name
      );
      expect(setting?.value).toBe("false");
    }
  );

  it("keeps the card liability account optional in the schema", () => {
    // It is required for a provider install, but push-only never renders the
    // field — a `.min(1)` here made the entire settings form unsaveable in that
    // mode. Requiredness is enforced in `convergeRamp` / `rampHealthcheck`, both
    // behind `rampOwnsCodingSurface`.
    const parsed = Ramp.schema.safeParse({ pushInvoices: "true" });
    expect(parsed.success).toBe(true);
  });
});

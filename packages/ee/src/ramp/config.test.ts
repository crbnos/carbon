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

describe("Ramp settings by install mode", () => {
  it("offers every setting but the bill coding in provider mode", () => {
    // Provider mode is today's behaviour and must be unchanged by the gate.
    // Carbon books the payable there, so its bills stay coded to payables.
    expect(offeredSettings("provider")).toEqual(
      (Ramp.settings as IntegrationSetting[])
        .map((s) => s.name)
        .filter(
          (name) =>
            name !== "codeBillsFromInvoice" && name !== "billDefaultCoding"
        )
    );
  });

  it("offers the entity scope, the outbound pushes and the bill coding in push-only mode", () => {
    expect(offeredSettings("push-only")).toEqual([
      "entityId",
      "pushPurchaseOrders",
      "pushInvoices",
      "codeBillsFromInvoice",
      "billDefaultCoding"
    ]);
  });

  it("keeps the card liability account optional in the schema", () => {
    // It is required for a provider install, but push-only never renders the
    // field — a `.min(1)` here made the entire settings form unsaveable in that
    // mode. Requiredness is enforced in `convergeRamp` / `rampHealthcheck`, both
    // behind `rampOwnsCodingSurface`.
    const parsed = Ramp.schema.safeParse({ pushInvoices: "true" });
    expect(parsed.success).toBe(true);
  });
});

describe("the Default coding setting", () => {
  const saves = (billDefaultCoding: string) =>
    Ramp.schema.safeParse({ billDefaultCoding }).success;

  // A short list renders as cards, which cannot be deselected: None is how a
  // default is removed, and saving it blank removes the stored value.
  it("offers None, which saves blank", () => {
    const setting = (Ramp.settings as IntegrationSetting[]).find(
      (s) => s.name === "billDefaultCoding"
    );
    expect(setting?.noneLabel).toBe("None");
    expect(saves("")).toBe(true);
  });

  it("saves a value naming a field and its option", () => {
    expect(saves(JSON.stringify(["dept", "mfg"]))).toBe(true);
  });

  // The sync reads an unreadable value as no default at all, so it is refused
  // when saved rather than dropped silently later.
  it.each([
    ["not JSON", "dept:mfg"],
    ["one part", JSON.stringify(["dept"])],
    ["an empty option", JSON.stringify(["dept", ""])]
  ])("refuses a value that is %s", (_, value) => {
    expect(saves(value)).toBe(false);
  });
});

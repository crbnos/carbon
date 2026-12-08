// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { resolveCapabilities } from "./capabilities";
import {
  applyPartyContactRequirements,
  partyContactSettingsToEnable
} from "./party-contact";

/**
 * The bug this exists to stop coming back: `requireSupplierContactAndLocation` shipped OFF
 * and nothing turned it on, so a company with Ramp connected still issued
 * purchase orders against suppliers with no contact — and every bill for them
 * failed at push time with "needs a contact email", far too late for the person
 * who raised the order to fix it.
 */
describe("partyContactSettingsToEnable", () => {
  it("enables the supplier setting for a provider that cannot create a vendor without a contact and location", () => {
    expect(
      partyContactSettingsToEnable({
        requiresPartyContactAndLocation: ["supplier"]
      })
    ).toEqual(["requireSupplierContactAndLocation"]);
  });

  it("enables nothing for a provider that declares no such requirement", () => {
    // The default, and it must stay the default: connecting an accounting
    // provider that treats a vendor email and address as optional (Rillet,
    // Xero, QBO) must NOT impose a company-wide data-entry policy.
    expect(
      partyContactSettingsToEnable({ requiresPartyContactAndLocation: [] })
    ).toEqual([]);
    expect(
      partyContactSettingsToEnable(resolveCapabilities(undefined))
    ).toEqual([]);
  });

  it("maps each party kind to its own setting, independently", () => {
    expect(
      partyContactSettingsToEnable({
        requiresPartyContactAndLocation: ["customer"]
      })
    ).toEqual(["requireCustomerContactAndLocation"]);

    expect(
      partyContactSettingsToEnable({
        requiresPartyContactAndLocation: ["supplier", "customer"]
      })
    ).toEqual([
      "requireSupplierContactAndLocation",
      "requireCustomerContactAndLocation"
    ]);
  });

  it("reads the requirement through resolveCapabilities, so an undeclared provider is safe", () => {
    // `capabilities.requiresPartyContactAndLocation` is optional on the
    // declaration. Reading it raw would answer `undefined` and crash the map for
    // every provider that has not declared one.
    const resolved = resolveCapabilities({
      role: "spend",
      transport: "rest",
      supportsWebhooks: true,
      ownsRemoteCodingSurface: false,
      ownsLedgerFamilies: ["ap"]
    });

    expect(resolved.requiresPartyContactAndLocation).toEqual([]);
    expect(partyContactSettingsToEnable(resolved)).toEqual([]);
  });
});

// What it writes: tests/integration/integrations/ramp-connection.ee.test.ts.
it("applyPartyContactRequirements reads and writes nothing for a provider that declares no requirement", async () => {
  expect(
    await applyPartyContactRequirements({} as never, "comp_1", {
      requiresPartyContactAndLocation: []
    })
  ).toEqual([]);
});

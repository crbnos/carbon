// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import type { SyncProviderCapabilities } from "./capabilities";
import { buildIntegrationTopology, type ProviderDescriptor } from "./topology";

const RILLET: ProviderDescriptor = {
  integrationId: "rillet",
  role: "accounting",
  capabilities: {
    role: "accounting",
    transport: "rest",
    supportsWebhooks: true,
    supportsJournalPush: true
  }
};

/** Xero declares NO capabilities at all — the default path must handle it. */

function spend(
  overrides: Partial<Extract<SyncProviderCapabilities, { role: "spend" }>> = {}
): ProviderDescriptor {
  return {
    integrationId: "ramp",
    role: "spend",
    capabilities: {
      role: "spend",
      transport: "rest",
      supportsWebhooks: true,
      ownsRemoteCodingSurface: true,
      ownsLedgerFamilies: [],
      ...overrides
    }
  };
}

describe("buildIntegrationTopology", () => {
  it("keeps ledger ownership and identity independent of active bank feeds", () => {
    const installed = [
      { id: "ramp", active: true },
      { id: "rillet", active: true }
    ];
    const providers = [RILLET, spend()];
    const before = buildIntegrationTopology(installed, providers);
    const banks = ["plaid", "other-bank"];
    const after = buildIntegrationTopology(
      [...installed, ...banks.map((id) => ({ id, active: true }))],
      [
        ...providers,
        ...banks.map((integrationId) => ({
          integrationId,
          role: "banking" as const
        }))
      ]
    );
    expect(after.accounting).toEqual(before.accounting);
    expect(after.spend).toEqual(before.spend);
    expect(after.ledgerOwnership).toEqual(before.ledgerOwnership);
    expect(after.identityScope("ramp")).toEqual(before.identityScope("ramp"));
  });

  describe("identity scope", () => {
    it("stays carbon while the spend provider owns its coding surface", () => {
      const t = buildIntegrationTopology(
        [
          { id: "rillet", active: true },
          { id: "ramp", active: true }
        ],
        [RILLET, spend({ ownsRemoteCodingSurface: true })]
      );
      expect(t.identityScope("ramp")).toEqual({ kind: "carbon" });
    });

    it("delegates to the accounting provider when it does not", () => {
      const t = buildIntegrationTopology(
        [
          { id: "rillet", active: true },
          { id: "ramp", active: true }
        ],
        [RILLET, spend({ ownsRemoteCodingSurface: false })]
      );
      expect(t.identityScope("ramp")).toEqual({
        kind: "delegated",
        toIntegrationId: "rillet"
      });
    });
  });
});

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

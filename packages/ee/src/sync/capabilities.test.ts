// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  resolveCapabilities,
  type SyncProviderCapabilities
} from "./capabilities";

describe("resolveCapabilities", () => {
  it("resolves an undeclared provider to the documented defaults", () => {
    // XeroProvider deliberately declares no capabilities object at all. Every
    // read must therefore go through here — reading `provider.capabilities?.x`
    // gives undefined for Xero on every single question.
    expect(resolveCapabilities(undefined)).toEqual({
      role: "accounting",
      transport: "rest",
      supportsWebhooks: false,
      supportsJournalPush: true,
      externalAddressing: { account: "code" },
      searchableCounterparts: [],
      importableEntities: [],
      ownsRemoteCodingSurface: true,
      ownsLedgerFamilies: [],
      requiresPartyContactAndLocation: []
    });
  });

  it("merges a declared addressing over the default rather than replacing it", () => {
    const declared: SyncProviderCapabilities = {
      role: "accounting",
      transport: "rest",
      supportsWebhooks: false,
      supportsJournalPush: true,
      externalAddressing: { vendor: "id" }
    };
    const resolved = resolveCapabilities(declared);
    expect(resolved.externalAddressing.vendor).toBe("id");
    expect(resolved.externalAddressing.account).toBe("code");
  });

  it("omits maxJournalDimensionSlots when the provider declares none", () => {
    // Absent must stay absent: "no cap" and "a cap of undefined" read the same
    // at a call site, but Rillet genuinely has no cap and must not acquire one.
    const resolved = resolveCapabilities({
      role: "accounting",
      transport: "rest",
      supportsWebhooks: true,
      supportsJournalPush: true
    });
    expect(resolved.maxJournalDimensionSlots).toBeUndefined();
    expect("maxJournalDimensionSlots" in resolved).toBe(false);
  });

  it("carries a declared dimension cap through", () => {
    const resolved = resolveCapabilities({
      role: "accounting",
      transport: "rest",
      supportsWebhooks: false,
      supportsJournalPush: true,
      maxJournalDimensionSlots: 2
    });
    expect(resolved.maxJournalDimensionSlots).toBe(2);
  });

  it("resolves a spend provider's own members and denies journal push", () => {
    const resolved = resolveCapabilities({
      role: "spend",
      transport: "rest",
      supportsWebhooks: true,
      ownsRemoteCodingSurface: false,
      ownsLedgerFamilies: ["ap"]
    });
    expect(resolved.role).toBe("spend");
    expect(resolved.ownsRemoteCodingSurface).toBe(false);
    expect(resolved.ownsLedgerFamilies).toEqual(["ap"]);
    // A spend platform never pushes Carbon's journals; only the GL owner does.
    expect(resolved.supportsJournalPush).toBe(false);
  });
});

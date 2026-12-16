// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { resolvePostingSyncSettings } from "../accounting/core/posting";
import { resolveSyncConfig } from "../accounting/core/service";
import { applyLedgerDelegation, backingEntitiesOfFamily } from "./delegation";
import { buildIntegrationTopology, type ProviderDescriptor } from "./topology";

const RILLET: ProviderDescriptor = {
  integrationId: "rillet",
  role: "accounting"
};

function ramp(
  ownsLedgerFamilies: Array<"ar" | "ap" | "creditMemo" | "supplierCredit">
) {
  return {
    integrationId: "ramp",
    role: "spend" as const,
    capabilities: {
      role: "spend" as const,
      transport: "rest" as const,
      supportsWebhooks: true,
      ownsRemoteCodingSurface: false,
      ownsLedgerFamilies
    }
  };
}

const ROWS = [
  { id: "rillet", active: true },
  { id: "ramp", active: true }
];

function apply(
  families: Array<"ar" | "ap" | "creditMemo" | "supplierCredit">,
  integrationId?: string
) {
  return applyLedgerDelegation({
    settings: resolvePostingSyncSettings(null),
    syncConfig: resolveSyncConfig(null),
    topology: buildIntegrationTopology(ROWS, [RILLET, ramp(families)]),
    integrationId
  });
}

describe("backingEntitiesOfFamily", () => {
  it("resolves a memo family to its own entity", () => {
    expect(backingEntitiesOfFamily("creditMemo")).toEqual(["creditMemo"]);
    expect(backingEntitiesOfFamily("supplierCredit")).toEqual([
      "supplierCredit"
    ]);
  });
});

describe("applyLedgerDelegation", () => {
  it("works for AR without any AP-shaped special case", () => {
    const result = apply(["ar"]);
    expect(result.settings.families.ar).toBe("none");
    expect(result.syncConfig.entities.invoice.enabled).toBe(false);
    expect(result.settings.families.ap).toBe("documents");
    expect(result.syncConfig.entities.bill.enabled).toBe(true);
  });

  it("names a delegated family Carbon still adjusts, and leaves it unset otherwise", () => {
    const settings = resolvePostingSyncSettings(null);
    const syncConfig = resolveSyncConfig(null);
    const spend = ramp(["ap"]);
    const adjusted = applyLedgerDelegation({
      settings,
      syncConfig,
      topology: buildIntegrationTopology(ROWS, [
        RILLET,
        {
          ...spend,
          capabilities: {
            ...spend.capabilities,
            adjustedLedgerFamilies: ["ap"]
          }
        }
      ])
    });
    // Still off for documents: only what the bill differs by goes out.
    expect(adjusted.settings.families.ap).toBe("none");
    expect(adjusted.settings.adjustedFamilies).toEqual(["ap"]);
    expect(apply(["ap"]).settings).not.toHaveProperty("adjustedFamilies");
  });

  it("marks the settings as delegation-applied", () => {
    expect(apply([]).settings.ledgerDelegationApplied).toBe(true);
  });
});

describe("the owner of a delegated family keeps it", () => {
  /**
   * Delegation redirects a family TO an integration. Resolving that
   * integration's own configuration must not then switch the family off, or the
   * delegate stops receiving the documents the delegation exists to route to it.
   *
   * Observed live 2026-09-26: with Ramp in push-only (owning `ap`) and Rillet
   * installed, reconciling for RAMP disabled Ramp's own `bill` entity, so no bill
   * operation was ever enqueued — while purchase orders, which belong to no
   * ledger family, pushed normally.
   */
  it("disables the AP entities for everyone EXCEPT ramp", () => {
    // Rillet's config: AP is delegated away, so its bill entity is off.
    expect(apply(["ap"], "rillet").syncConfig.entities.bill?.enabled).toBe(
      false
    );
    // Ramp's own config: it OWNS ap, so its bill entity stays on.
    expect(apply(["ap"], "ramp").syncConfig.entities.bill?.enabled).not.toBe(
      false
    );
  });
});

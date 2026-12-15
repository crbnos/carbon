// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { DEFAULT_SYNC_CONFIG, ProviderID, validateSyncConfig } from "./models";
import { REQUIRED_SYNC_SUBSCRIPTIONS } from "./subscriptions";

const tablesOf = (providerId: (typeof ProviderID)[keyof typeof ProviderID]) =>
  REQUIRED_SYNC_SUBSCRIPTIONS[providerId].map((s) => s.table);

describe("REQUIRED_SYNC_SUBSCRIPTIONS", () => {
  // address is covered by its parent's bump; item would push the whole parts
  // catalog — documents that need an item sync it on demand.
  it.each(Object.values(ProviderID))(
    "%s never subscribes address or item",
    (providerId) => {
      expect(tablesOf(providerId)).not.toContain("address");
      expect(tablesOf(providerId)).not.toContain("item");
    }
  );

  it("subscribes payment only for the push-capable providers", () => {
    expect(
      Object.values(ProviderID).filter((providerId) =>
        tablesOf(providerId).includes("payment")
      )
    ).toEqual([ProviderID.XERO, ProviderID.QUICKBOOKS, ProviderID.RILLET]);
  });
});

describe("validateSyncConfig item dependency", () => {
  const withItemsOff = (...entities: string[]) => {
    const config = structuredClone(DEFAULT_SYNC_CONFIG);
    config.entities.item.enabled = false;
    for (const entity of entities) {
      config.entities[entity as keyof typeof config.entities].enabled = true;
    }
    return validateSyncConfig(config);
  };

  // Bills and AR invoices are account-coded; no line names a Carbon item.
  it.each([
    ["bill", "vendor", "Bills"],
    ["invoice", "customer", "Sales Invoices"]
  ])("allows %s sync with items off", (entity, party, label) => {
    expect(
      withItemsOff(entity, party).filter((e) => e.includes(label))
    ).toEqual([]);
  });

  it.each(["purchaseOrder", "salesOrder", "inventoryAdjustment"])(
    "still requires items for %s, whose lines name them",
    (entity) => {
      expect(
        withItemsOff(entity, "customer", "vendor").some((e) =>
          e.includes("Items")
        )
      ).toBe(true);
    }
  );
});

// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { buildSpendSyncConfig } from "./sync-config";

describe("buildSpendSyncConfig", () => {
  it("enables a ceilinged entity when its toggle is absent", () => {
    const config = buildSpendSyncConfig({ ceiling: { purchaseOrder: true } });

    expect(config.entities.purchaseOrder).toMatchObject({
      enabled: true,
      direction: "push-to-accounting",
      owner: "carbon"
    });
  });

  it("lets the ceiling beat a toggle that is on", () => {
    // This is the whole mechanism push-only mode rests on: a user cannot
    // toggle on something the install mode forbids.
    const config = buildSpendSyncConfig({
      ceiling: { bill: false },
      toggles: { bill: true }
    });

    expect(config.entities.bill.enabled).toBe(false);
  });

  it("does not disturb the accounting defaults it starts from", () => {
    const config = buildSpendSyncConfig({ ceiling: { purchaseOrder: true } });

    // journalEntry defaults ON for accounting providers; a spend provider must
    // not inherit that just because it shares the shape.
    expect(config.entities.journalEntry.enabled).toBe(false);
  });
});

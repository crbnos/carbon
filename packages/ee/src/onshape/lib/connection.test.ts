// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { isOnshapeAssetSyncOn } from "./connection";

// A backfill or a release webhook pulls CAD files onto items: only a company
// that turned asset sync on, on a live connection, asked for that.
describe("isOnshapeAssetSyncOn", () => {
  it("is on for an active connection whose owner turned asset sync on", () => {
    expect(
      isOnshapeAssetSyncOn({
        active: true,
        metadata: { assetSyncEnabled: true }
      })
    ).toBe(true);
  });

  it.each([
    ["no connection", null],
    [
      "an inactive one",
      { active: false, metadata: { assetSyncEnabled: true } }
    ],
    ["one turned off", { active: true, metadata: { assetSyncEnabled: false } }],
    ["one never set", { active: true, metadata: {} }],
    // The settings form posts strings; only the saved boolean counts.
    ["a stray string", { active: true, metadata: { assetSyncEnabled: "true" } }]
  ])("is off for %s", (_, connection) => {
    expect(isOnshapeAssetSyncOn(connection)).toBe(false);
  });
});

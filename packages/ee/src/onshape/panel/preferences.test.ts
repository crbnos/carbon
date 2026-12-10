// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { DEFAULT_PUSH_DEFAULTS, parsePushDefaults } from "./preferences";

describe("parsePushDefaults", () => {
  it("returns the documented defaults for anything that is not an object", () => {
    for (const value of [null, undefined, "onshape", 7, []]) {
      expect(parsePushDefaults(value)).toEqual(DEFAULT_PUSH_DEFAULTS);
    }
  });

  it("ignores the integration's other metadata keys", () => {
    expect(
      parsePushDefaults({ credentials: { access_token: "x" }, propertyMap: [] })
    ).toEqual(DEFAULT_PUSH_DEFAULTS);
  });

  it("falls back per field, keeping the values that do parse", () => {
    const parsed = parsePushDefaults({
      defaultUnitOfMeasureCode: "   ",
      defaultReplenishmentSystem: "Borrow",
      defaultItemTrackingType: "Serial"
    });
    expect(parsed.unitOfMeasureCode).toBeNull();
    expect(parsed.replenishmentSystem).toBe("Make");
    expect(parsed.itemTrackingType).toBe("Serial");
  });
});

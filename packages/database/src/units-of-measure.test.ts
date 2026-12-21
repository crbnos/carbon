// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { seedUnitsOfMeasure, unitOfMeasureCatalog } from "./units-of-measure";

const key = (value: string) => value.replace(/\s+/g, "").toLowerCase();

const activeNames = (useMetric: boolean) =>
  seedUnitsOfMeasure(useMetric)
    .filter((unit) => unit.active)
    .map((unit) => unit.name);

describe("unitOfMeasureCatalog", () => {
  it("gives each unit its own code and name, ignoring case, within the column limits", () => {
    const codes = unitOfMeasureCatalog.map((u) => key(u.code));
    const names = unitOfMeasureCatalog.map((u) => key(u.name));
    // The unit_of_measure_enforce_unique_code interceptor refuses a code that
    // differs from another only in case.
    expect(new Set(codes).size).toBe(codes.length);
    expect(new Set(names).size).toBe(names.length);
    for (const unit of unitOfMeasureCatalog) {
      expect(unit.code).not.toMatch(/\s/);
      expect(unit.code.length).toBeLessThanOrEqual(10);
      expect(unit.name.length).toBeLessThanOrEqual(50);
    }
  });
});

describe("seedUnitsOfMeasure", () => {
  it("activates the 17 units an imperial company always had, and the imperial area and volume units", () => {
    expect(activeNames(false).sort()).toEqual(
      [
        "Each",
        "Case",
        "Pack",
        "Pallet",
        "Roll",
        "Box",
        "Bag",
        "Drum",
        "Gallon",
        "Liter",
        "Ounce",
        "Pound",
        "Ton",
        "Yard",
        "Meter",
        "Inch",
        "Foot",
        "Square Foot",
        "Cubic Foot"
      ].sort()
    );
  });

  it("activates the count and metric units of a metric company, and no imperial unit", () => {
    expect(activeNames(true)).toEqual([
      "Each",
      "Case",
      "Pack",
      "Pallet",
      "Roll",
      "Box",
      "Bag",
      "Drum",
      "Gram",
      "Kilogram",
      "Tonne",
      "Millimeter",
      "Centimeter",
      "Meter",
      "Square Meter",
      "Cubic Meter",
      "Milliliter",
      "Liter"
    ]);
  });
});

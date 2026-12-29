// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  type CustomFieldPrintType,
  formatCustomFieldValue,
  labelTrackingType,
  shelfLifeTypeLabel
} from "./item-print-facts";

const type = (flags: Partial<CustomFieldPrintType> = {}) => ({
  isBoolean: false,
  isDate: false,
  isUser: false,
  isCustomer: false,
  isSupplier: false,
  ...flags
});
const names = new Map([
  ["usr_1", "Jordan Lee"],
  ["cus_1", "Globex Corporation"],
  ["sup_1", "Initech Supply"]
]);
const format = (value: unknown, flags?: Partial<CustomFieldPrintType>) =>
  formatCustomFieldValue(value, type(flags), names, (date) => `<${date}>`);

describe("shelfLifeTypeLabel", () => {
  it("prints each shelf-life mode by its name on screen", () => {
    expect(shelfLifeTypeLabel("Fixed Duration")).toBe("Fixed Shelf Life");
    expect(shelfLifeTypeLabel("Calculated")).toBe("Inherit From Materials");
    expect(shelfLifeTypeLabel("Set on Receipt")).toBe("Entered At Receipt");
  });

  it("prints empty for an item with no shelf-life row", () => {
    expect(shelfLifeTypeLabel(undefined)).toBe("");
    expect(shelfLifeTypeLabel(null)).toBe("");
  });
});

describe("formatCustomFieldValue", () => {
  it("prints a boolean as Yes or No", () => {
    expect(format(true, { isBoolean: true })).toBe("Yes");
    expect(format("true", { isBoolean: true })).toBe("Yes");
    expect(format("on", { isBoolean: true })).toBe("Yes");
    expect(format(false, { isBoolean: true })).toBe("No");
    expect(format("false", { isBoolean: true })).toBe("No");
  });

  it("prints a switched-off Yes/No field as No", () => {
    for (const value of ["", null, undefined]) {
      expect(format(value, { isBoolean: true })).toBe("No");
    }
  });

  it("prints a date the way its document prints dates", () => {
    expect(format("2027-01-10", { isDate: true })).toBe("<2027-01-10>");
  });

  it("prints a user, customer or supplier as its name", () => {
    expect(format("usr_1", { isUser: true })).toBe("Jordan Lee");
    expect(format("cus_1", { isCustomer: true })).toBe("Globex Corporation");
    expect(format("sup_1", { isSupplier: true })).toBe("Initech Supply");
  });

  it("prints nothing for a name it could not read", () => {
    expect(format("usr_unknown", { isUser: true })).toBe("");
  });

  it("prints text and numbers as they are", () => {
    expect(format("Keep dry")).toBe("Keep dry");
    expect(format(12.5)).toBe("12.5");
  });

  it("prints an empty value as empty, unless it is a Yes/No field", () => {
    for (const flags of [{}, { isDate: true }]) {
      expect(format(null, flags)).toBe("");
      expect(format(undefined, flags)).toBe("");
      expect(format("", flags)).toBe("");
    }
  });
});

describe("labelTrackingType", () => {
  it.each(["Serial", "Batch"] as const)(
    "prints a %s item's tracking whatever the unit's quantity",
    (tracking) => {
      expect(labelTrackingType(tracking, 1)).toBe(tracking);
      expect(labelTrackingType(tracking, 5)).toBe(tracking);
    }
  );

  // A job unit of an Inventory-tracked part still carries its number and quantity.
  it.each(["Inventory", "Non-Inventory", "", null, undefined])(
    "prints a %s item's unit of one as a serial, of more as a batch",
    (tracking) => {
      expect(labelTrackingType(tracking, 1)).toBe("Serial");
      expect(labelTrackingType(tracking, 5)).toBe("Batch");
    }
  );
});

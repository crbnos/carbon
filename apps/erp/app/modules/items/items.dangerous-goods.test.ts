// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { itemDangerousGoodsValidator } from "./items.models";

const parse = (value: unknown) => itemDangerousGoodsValidator.safeParse(value);

const fieldsOf = (value: unknown) => {
  const result = parse(value);
  return result.success
    ? []
    : result.error.issues.map((issue) => issue.path.join("."));
};

// What the Details card posts for a paint.
const paintForm = {
  itemId: "item_1",
  classification: "Dangerous Goods",
  unNumber: "un 1263",
  properShippingName: " Paint ",
  technicalName: "",
  hazardClass: "3",
  packingGroup: "II",
  limitedQuantity: "on"
};

describe("itemDangerousGoodsValidator", () => {
  it("reads a posted form and an API call as the same classification", () => {
    const fromForm = parse(paintForm);
    const fromApi = parse({
      itemId: "item_1",
      classification: "Dangerous Goods",
      unNumber: "UN1263",
      properShippingName: "Paint",
      technicalName: null,
      hazardClass: "3",
      compatibilityGroup: null,
      subsidiaryHazards: [],
      packingGroup: "II",
      limitedQuantity: true,
      marinePollutant: false
    });
    expect(fromForm.success && fromForm.data).toEqual({
      itemId: "item_1",
      classification: "Dangerous Goods",
      unNumber: "UN1263",
      properShippingName: "Paint",
      technicalName: undefined,
      hazardClass: "3",
      compatibilityGroup: undefined,
      subsidiaryHazards: [],
      packingGroup: "II",
      limitedQuantity: true,
      marinePollutant: false
    });
    expect(fromApi.success && fromApi.data).toEqual(
      fromForm.success && fromForm.data
    );
  });

  // An API caller can send what the one-line input of the card cannot.
  it("saves a name with a line break or a tab as one line", () => {
    const result = parse({
      ...paintForm,
      properShippingName: "Paint\nrelated\t material",
      technicalName: "\u00a0xylene \r\n toluene\u00a0"
    });

    expect(result.data).toMatchObject({
      properShippingName: "Paint related material",
      technicalName: "xylene toluene"
    });
  });

  it("refuses a name made only of characters that print nothing", () => {
    expect(
      fieldsOf({ ...paintForm, properShippingName: "\u200b\u0000\u202e" })
    ).toEqual(["properShippingName"]);
    expect(
      parse({ ...paintForm, properShippingName: "Pa\u0000int\u202e" }).data
    ).toMatchObject({ properShippingName: "Paint" });
  });

  it("takes the two states with no detail, and drops detail sent with them", () => {
    const cleared = parse({
      itemId: "item_1",
      classification: "Not Dangerous Goods",
      unNumber: "UN1263"
    });
    expect(cleared.success && cleared.data).toEqual({
      itemId: "item_1",
      classification: "Not Dangerous Goods"
    });
    expect(
      parse({ itemId: "item_1", classification: "Not Assessed" }).success
    ).toBe(true);
    expect(parse({ itemId: "item_1", classification: "Maybe" }).success).toBe(
      false
    );
    expect(parse({ classification: "Not Assessed" }).success).toBe(false);
  });

  it("names the field of each broken rule", () => {
    expect(
      fieldsOf({ itemId: "item_1", classification: "Dangerous Goods" })
    ).toEqual(["unNumber", "properShippingName", "hazardClass"]);
    expect(fieldsOf({ ...paintForm, unNumber: "UN126" })).toEqual(["unNumber"]);
    expect(fieldsOf({ ...paintForm, unNumber: "XX1263" })).toEqual([
      "unNumber"
    ]);
    expect(fieldsOf({ ...paintForm, hazardClass: "2.1" })).toEqual([
      "packingGroup"
    ]);
    expect(
      fieldsOf({ ...paintForm, hazardClass: "1.4", packingGroup: "" })
    ).toEqual(["compatibilityGroup"]);
    expect(fieldsOf({ ...paintForm, compatibilityGroup: "G" })).toEqual([
      "compatibilityGroup"
    ]);
    expect(fieldsOf({ ...paintForm, subsidiaryHazards: ["3"] })).toEqual([
      "subsidiaryHazards"
    ]);
  });

  it("accepts Class 1 with its compatibility group", () => {
    const fireworks = parse({
      ...paintForm,
      unNumber: "UN0336",
      properShippingName: "Fireworks",
      hazardClass: "1.4",
      compatibilityGroup: "G",
      packingGroup: ""
    });
    expect(fireworks.success).toBe(true);
  });
});

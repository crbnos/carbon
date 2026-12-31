// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  allowsPackingGroup,
  type DangerousGoodsDraft,
  dangerousGoodsProblems,
  formatDangerousGoodsDescription,
  isUnNumber,
  normalizeUnNumber,
  requiresCompatibilityGroup,
  toDangerousGoodsClassification
} from "./dangerous-goods";

const paint: DangerousGoodsDraft = {
  unNumber: "UN1263",
  properShippingName: "Paint",
  technicalName: null,
  hazardClass: "3",
  compatibilityGroup: null,
  subsidiaryHazards: [],
  packingGroup: "II",
  limitedQuantity: false,
  marinePollutant: false
};

const fields = (draft: DangerousGoodsDraft) =>
  dangerousGoodsProblems(draft).map((problem) => problem.field);

describe("formatDangerousGoodsDescription", () => {
  it("prints the basic description in the regulations' order", () => {
    expect(formatDangerousGoodsDescription(paint)).toBe(
      "UN1263, Paint, 3, PG II"
    );
  });

  it("prints subsidiary hazards in parentheses, in the stored order", () => {
    expect(
      formatDangerousGoodsDescription({
        ...paint,
        unNumber: "UN2744",
        properShippingName: "Cyclobutyl chloroformate",
        hazardClass: "6.1",
        subsidiaryHazards: ["8", "3"]
      })
    ).toBe("UN2744, Cyclobutyl chloroformate, 6.1, (8, 3), PG II");
  });

  it("prints the technical name after the shipping name, then the additional entries", () => {
    expect(
      formatDangerousGoodsDescription({
        ...paint,
        unNumber: "UN1993",
        properShippingName: "Flammable liquids, n.o.s.",
        technicalName: "Xylene, Benzene",
        limitedQuantity: true
      })
    ).toBe(
      "UN1993, Flammable liquids, n.o.s. (Xylene, Benzene), 3, PG II, Limited Quantity"
    );
    expect(
      formatDangerousGoodsDescription({
        ...paint,
        limitedQuantity: true,
        marinePollutant: true
      })
    ).toBe("UN1263, Paint, 3, PG II, Limited Quantity, Marine Pollutant");
  });

  it("joins a Class 1 compatibility group to the division and prints no packing group", () => {
    expect(
      formatDangerousGoodsDescription({
        ...paint,
        unNumber: "UN0336",
        properShippingName: "Fireworks",
        hazardClass: "1.4",
        compatibilityGroup: "G",
        packingGroup: null
      })
    ).toBe("UN0336, Fireworks, 1.4G");
  });

  it("prints nothing without a classification or a required element", () => {
    expect(formatDangerousGoodsDescription(null)).toBe("");
    expect(formatDangerousGoodsDescription(undefined)).toBe("");
    expect(formatDangerousGoodsDescription({ ...paint, unNumber: null })).toBe(
      ""
    );
    expect(
      formatDangerousGoodsDescription({ ...paint, properShippingName: "  " })
    ).toBe("");
  });
});

describe("UN number", () => {
  it("drops spaces and upper-cases, keeping the prefix", () => {
    expect(normalizeUnNumber(" un 1263 ")).toBe("UN1263");
    expect(normalizeUnNumber("na1993")).toBe("NA1993");
  });

  it("takes UN, NA or ID and exactly four digits", () => {
    expect(isUnNumber("UN1263")).toBe(true);
    expect(isUnNumber("NA1993")).toBe(true);
    expect(isUnNumber("ID8000")).toBe(true);
    expect(isUnNumber("UN0004")).toBe(true);
    expect(isUnNumber("UN126")).toBe(false);
    expect(isUnNumber("UN12634")).toBe(false);
    expect(isUnNumber("XX1263")).toBe(false);
    expect(isUnNumber("1263")).toBe(false);
    expect(isUnNumber("un1263")).toBe(false);
  });
});

describe("class rules", () => {
  it("asks only Class 1 for a compatibility group", () => {
    expect(requiresCompatibilityGroup("1.4")).toBe(true);
    expect(requiresCompatibilityGroup("3")).toBe(false);
    expect(requiresCompatibilityGroup(null)).toBe(false);
  });

  it("allows a packing group except for Class 1, Class 2, 6.2 and 7", () => {
    for (const hazardClass of ["1.1", "1.6", "2.1", "2.3", "6.2", "7"]) {
      expect(allowsPackingGroup(hazardClass)).toBe(false);
    }
    for (const hazardClass of ["3", "4.1", "5.2", "6.1", "8", "9"]) {
      expect(allowsPackingGroup(hazardClass)).toBe(true);
    }
  });
});

describe("dangerousGoodsProblems", () => {
  it("accepts a complete classification", () => {
    expect(dangerousGoodsProblems(paint)).toEqual([]);
    expect(
      dangerousGoodsProblems({
        ...paint,
        hazardClass: "1.4",
        compatibilityGroup: "S",
        packingGroup: null
      })
    ).toEqual([]);
    // The packing group is optional: Class 9 lithium batteries have none.
    expect(dangerousGoodsProblems({ ...paint, packingGroup: null })).toEqual(
      []
    );
  });

  it("requires the UN number, the shipping name and the class", () => {
    expect(fields({})).toEqual([
      "unNumber",
      "properShippingName",
      "hazardClass"
    ]);
    expect(fields({ ...paint, properShippingName: "   " })).toEqual([
      "properShippingName"
    ]);
  });

  it("refuses a malformed UN number and an unknown class", () => {
    expect(fields({ ...paint, unNumber: "UN126" })).toEqual(["unNumber"]);
    expect(fields({ ...paint, unNumber: "XX1263" })).toEqual(["unNumber"]);
    expect(fields({ ...paint, hazardClass: "10" })).toEqual(["hazardClass"]);
  });

  it("refuses a packing group on a class that has none", () => {
    expect(fields({ ...paint, hazardClass: "2.1" })).toEqual(["packingGroup"]);
    expect(fields({ ...paint, packingGroup: "IV" })).toEqual(["packingGroup"]);
  });

  it("requires a compatibility group for Class 1 and refuses it elsewhere", () => {
    expect(
      fields({ ...paint, hazardClass: "1.4", packingGroup: null })
    ).toEqual(["compatibilityGroup"]);
    expect(fields({ ...paint, compatibilityGroup: "G" })).toEqual([
      "compatibilityGroup"
    ]);
    expect(
      fields({
        ...paint,
        hazardClass: "1.4",
        compatibilityGroup: "I",
        packingGroup: null
      })
    ).toEqual(["compatibilityGroup"]);
  });

  it("limits subsidiary hazards to three distinct classes other than the class", () => {
    expect(
      fields({ ...paint, subsidiaryHazards: ["8", "6.1", "4.1"] })
    ).toEqual([]);
    expect(
      fields({ ...paint, subsidiaryHazards: ["8", "6.1", "4.1", "9"] })
    ).toEqual(["subsidiaryHazards"]);
    expect(fields({ ...paint, subsidiaryHazards: ["8", "8"] })).toEqual([
      "subsidiaryHazards"
    ]);
    expect(fields({ ...paint, subsidiaryHazards: ["3"] })).toEqual([
      "subsidiaryHazards"
    ]);
    expect(fields({ ...paint, subsidiaryHazards: ["11"] })).toEqual([
      "subsidiaryHazards"
    ]);
  });

  it("limits the names to 200 characters", () => {
    expect(fields({ ...paint, properShippingName: "x".repeat(201) })).toEqual([
      "properShippingName"
    ]);
    expect(fields({ ...paint, technicalName: "x".repeat(201) })).toEqual([
      "technicalName"
    ]);
  });
});

describe("toDangerousGoodsClassification", () => {
  it("reads a stored row, filling what the row leaves out", () => {
    expect(
      toDangerousGoodsClassification({
        unNumber: "UN1263",
        properShippingName: "Paint",
        hazardClass: "3",
        technicalName: ""
      })
    ).toEqual({
      unNumber: "UN1263",
      properShippingName: "Paint",
      technicalName: null,
      hazardClass: "3",
      compatibilityGroup: null,
      subsidiaryHazards: [],
      packingGroup: null,
      limitedQuantity: false,
      marinePollutant: false
    });
    expect(toDangerousGoodsClassification(paint)).toEqual(paint);
  });

  it("reads a row with no detail as no classification", () => {
    expect(toDangerousGoodsClassification(null)).toBeNull();
    expect(
      toDangerousGoodsClassification({
        unNumber: null,
        properShippingName: null,
        hazardClass: null,
        subsidiaryHazards: []
      })
    ).toBeNull();
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  distinctItemText,
  isInitialRevision,
  partLinkLabel,
  partsPerUnitQuantity,
  resolveItemRefs,
  validPartsPerUnit
} from "./items";

// An item's first revision is "0", or blank or NULL on older rows; every
// reader treats the three alike (revision-system.md).
describe("isInitialRevision", () => {
  it.each(["0", "", null, undefined])(
    "treats revision %j as the initial one",
    (revision) => {
      expect(isInitialRevision(revision)).toBe(true);
    }
  );

  it.each(["A", "1", "36 x 96"])(
    "treats revision %j as a later one",
    (revision) => {
      expect(isInitialRevision(revision)).toBe(false);
    }
  );
});

describe("distinctItemText", () => {
  it("keeps a name that differs from the readable id", () => {
    expect(distinctItemText("BRG-608", "Ball Bearing 608")).toBe(
      "Ball Bearing 608"
    );
  });

  it("ignores surrounding whitespace when comparing", () => {
    expect(distinctItemText("Calibration ", " Calibration")).toBeUndefined();
  });

  it("drops empty secondary text", () => {
    expect(distinctItemText("BRG-608", "")).toBeUndefined();
    expect(distinctItemText("BRG-608", null)).toBeUndefined();
    expect(distinctItemText("BRG-608", "  ")).toBeUndefined();
  });
});

// A part link shows the number an operator matches to the bin label, and the
// name that says what the part is; a name cut off still leaves the number.
describe("partLinkLabel", () => {
  it("shows the part number, then its name", () => {
    expect(
      partLinkLabel({
        name: "Reaction Wheel",
        readableIdWithRevision: "RW-010"
      })
    ).toBe("RW-010 · Reaction Wheel");
  });

  it("shows the revision the link points at", () => {
    expect(
      partLinkLabel({ name: "Strut", readableIdWithRevision: "ST-050.B" })
    ).toBe("ST-050.B · Strut");
  });

  it.each([null, "", "BOLT"])(
    "shows the number alone when the name is %j",
    (name) => {
      expect(partLinkLabel({ name, readableIdWithRevision: "BOLT" })).toBe(
        "BOLT"
      );
    }
  );
});

describe("resolveItemRefs", () => {
  const item = (
    readableId: string,
    revision = "",
    name: string | null = null
  ) => ({
    id: `item_${readableId}${revision}`,
    name,
    readableId,
    readableIdWithRevision: revision ? `${readableId}.${revision}` : readableId
  });

  it("finds a part by its number and names it as the editor does", () => {
    expect(
      resolveItemRefs(
        ["RW-010", "BOLT"],
        [item("RW-010", "", "Reaction Wheel"), item("BOLT")]
      )
    ).toEqual({
      found: new Map([
        ["RW-010", { id: "item_RW-010", label: "RW-010 · Reaction Wheel" }],
        ["BOLT", { id: "item_BOLT", label: "BOLT" }]
      ]),
      unknown: [],
      ambiguous: []
    });
  });

  it("takes the revision a number names, and the one revision a bare number has", () => {
    const { found } = resolveItemRefs(
      ["ST-050.B", "PCB-1"],
      [item("ST-050", "A"), item("ST-050", "B"), item("PCB-1", "C")]
    );
    expect(found).toEqual(
      new Map([
        ["ST-050.B", { id: "item_ST-050B", label: "ST-050.B" }],
        ["PCB-1", { id: "item_PCB-1C", label: "PCB-1.C" }]
      ])
    );
  });

  it("refuses to guess between revisions of a bare number", () => {
    expect(
      resolveItemRefs(["ST-050"], [item("ST-050", "B"), item("ST-050", "A")])
    ).toEqual({
      found: new Map(),
      unknown: [],
      ambiguous: [{ ref: "ST-050", options: ["ST-050.A", "ST-050.B"] }]
    });
  });

  it("refuses to guess between items that share a number", () => {
    const part = item("ST-050");
    const tool = { ...item("ST-050"), id: "tool_ST-050" };
    expect(resolveItemRefs(["ST-050"], [part, tool])).toEqual({
      found: new Map(),
      unknown: [],
      ambiguous: [{ ref: "ST-050", options: ["ST-050"] }]
    });
  });

  it("reports a number no item has", () => {
    expect(resolveItemRefs(["RW-999"], [item("RW-010")]).unknown).toEqual([
      "RW-999"
    ]);
  });
});

describe("partsPerUnitQuantity", () => {
  it("stores 1 / partsPerUnit, unrounded", () => {
    expect(partsPerUnitQuantity({ quantity: 0.5, partsPerUnit: 72 })).toEqual({
      quantity: 1 / 72,
      partsPerUnit: 72
    });
  });

  it("keeps the given quantity when there is no parts per unit", () => {
    expect(partsPerUnitQuantity({ quantity: 0.2 })).toEqual({
      quantity: 0.2,
      partsPerUnit: undefined
    });
    expect(partsPerUnitQuantity({ quantity: 0.2, partsPerUnit: null })).toEqual(
      { quantity: 0.2, partsPerUnit: undefined }
    );
  });

  it("reads 0, NaN and a value below 1 as no parts per unit", () => {
    for (const partsPerUnit of [0, Number.NaN, 0.5, -3]) {
      expect(partsPerUnitQuantity({ quantity: 2, partsPerUnit })).toEqual({
        quantity: 2,
        partsPerUnit: undefined
      });
    }
  });
});

describe("validPartsPerUnit", () => {
  it("keeps a value of 1 or more", () => {
    expect(validPartsPerUnit(1)).toBe(1);
    expect(validPartsPerUnit(72)).toBe(72);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  getMaterialItems,
  getMaterialSizes,
  selectableUnitsOfMeasure
} from "./items.utils";

const units = [
  { value: "EA", label: "Each", active: true },
  { value: "kg", label: "Kilogram", active: true },
  { value: "LB", label: "Pound", active: false },
  { value: "INCH", label: "Inch", active: false }
];

describe("selectableUnitsOfMeasure", () => {
  it("offers the active units", () => {
    expect(selectableUnitsOfMeasure(units).map((u) => u.value)).toEqual([
      "EA",
      "kg"
    ]);
  });
});

// A material made without sizes is one item of the initial revision; each size
// is its own item whose revision is the size (`newMaterialRevisions`).
const materialItem = (id: string, revision: string | null) => ({
  id,
  revision,
  methodType: "Purchase to Order",
  type: "Material"
});

describe("material items and sizes", () => {
  it("gives each item its size, in the view's order", () => {
    expect(
      getMaterialItems([
        materialItem("item1", "36 x 96"),
        materialItem("item2", "48 x 96")
      ])
    ).toEqual([
      { id: "item1", size: "36 x 96" },
      { id: "item2", size: "48 x 96" }
    ]);
  });

  it.each(["0", "", null])(
    "gives the item of revision %j no size",
    (initial) => {
      expect(
        getMaterialItems([
          materialItem("item1", initial),
          materialItem("item2", "36 x 96")
        ])
      ).toEqual([
        { id: "item1", size: null },
        { id: "item2", size: "36 x 96" }
      ]);
    }
  );

  it("lists as sizes only the items that have one", () => {
    expect(
      getMaterialSizes([
        materialItem("item1", "0"),
        materialItem("item2", "36 x 96")
      ])
    ).toEqual([{ id: "item2", size: "36 x 96" }]);
  });

  it("has no items when the material has no revisions", () => {
    expect(getMaterialItems(null)).toEqual([]);
  });

  it("has no items when the revisions are not of the view's shape", () => {
    expect(getMaterialItems([{ id: "item1", size: "36 x 96" }])).toEqual([]);
  });
});

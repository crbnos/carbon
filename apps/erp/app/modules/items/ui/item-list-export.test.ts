// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { MATERIAL_LIST_EXPORT_VALUES } from "./item-list-export";

// A material made without sizes is one item of the initial revision; each size
// is its own item whose revision is the size (`newMaterialRevisions`).
const materialItem = (id: string, revision: string) => ({
  id,
  revision,
  methodType: "Purchase to Order",
  type: "Material"
});

describe("materials list export", () => {
  it("exports the bare material ID, as the cell shows it", () => {
    expect(
      MATERIAL_LIST_EXPORT_VALUES.id({
        readableId: "SHEET-14GA",
        readableIdWithRevision: "SHEET-14GA.48 x 96"
      })
    ).toBe("SHEET-14GA");
  });

  it("exports the sizes joined with a semicolon, without the item that has none", () => {
    expect(
      MATERIAL_LIST_EXPORT_VALUES.sizes({
        revisions: [
          materialItem("item1", "0"),
          materialItem("item2", "36 x 96"),
          materialItem("item3", "48 x 96")
        ]
      })
    ).toBe("36 x 96; 48 x 96");
  });

  it("exports no sizes for a material made without them", () => {
    expect(
      MATERIAL_LIST_EXPORT_VALUES.sizes({
        revisions: [materialItem("item1", "0")]
      })
    ).toBeNull();
  });
});

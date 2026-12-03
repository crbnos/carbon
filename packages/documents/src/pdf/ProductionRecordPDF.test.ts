// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  type ProductionRecordPdfColumn,
  type ProductionRecordPdfTable,
  productionRecordColumnLayout
} from "./ProductionRecordPDF";

const fit = (label: string, holdsIds = false): ProductionRecordPdfColumn => ({
  label,
  size: "fit",
  holdsIds
});
const fill = (label: string): ProductionRecordPdfColumn => ({
  label,
  size: "fill"
});

const materials = (rows: string[][]): ProductionRecordPdfTable => ({
  title: "1. Materials",
  columns: [
    fill("Step"),
    fit("Item", true),
    fill("Description"),
    fit("Batch or Serial", true),
    fit("Unit"),
    { ...fit("Quantity"), align: "right" }
  ],
  rows
});

const widthOf = (table: ProductionRecordPdfTable, label: string) =>
  productionRecordColumnLayout(table).find((c) => c.column.label === label)
    ?.width ?? 0;

describe("productionRecordColumnLayout", () => {
  const table = materials([
    ["", "CN-GREASE-001", "Krytox 240 AC Lubricant", "LOT-2611", "LB", "0.25"],
    ["", "FST-M6-A286", "M6 x 10 A286 Fastener", "", "EA", "24"]
  ]);

  it("leaves out a column that is empty on every row", () => {
    expect(
      productionRecordColumnLayout(table).map((c) => c.column.label)
    ).toEqual(["Item", "Description", "Batch or Serial", "Unit", "Quantity"]);
  });

  it("fills the table's width exactly", () => {
    const total = productionRecordColumnLayout(table, 500).reduce(
      (sum, c) => sum + c.width,
      0
    );
    expect(total).toBeCloseTo(500);
  });

  it("gives the leftover room to the description, not to the ids", () => {
    expect(widthOf(table, "Description")).toBeGreaterThan(
      widthOf(table, "Item") * 2
    );
  });

  it("keeps a short id whole when the row is crowded with text", () => {
    const crowded = materials([
      [
        "2. Weld bracket assemblies on the second fixture",
        "BUS-STR-001",
        "Structural frame assembly, welded and inspected before paint",
        "SN-STR-0007",
        "EA",
        "1"
      ]
    ]);
    const wide = materials([["", "BUS-STR-001", "Frame", "", "EA", "1"]]);
    // The same width it gets with room to spare: the text wraps instead.
    expect(widthOf(crowded, "Item")).toBeCloseTo(widthOf(wide, "Item"));
  });
});

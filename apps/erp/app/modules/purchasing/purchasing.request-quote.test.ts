// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";

import {
  getRfqLinesFromMethod,
  groupRequestQuoteLines,
  toPurchaseQuantity
} from "./purchasing.models";

describe("getRfqLinesFromMethod", () => {
  const row = (
    methodMaterialId: string,
    parentMaterialId: string,
    itemReadableId: string,
    quantity: number,
    methodType = "Pull from Inventory",
    replenishmentSystem = "Buy",
    isPickDescendant = false
  ) => ({
    methodMaterialId,
    parentMaterialId,
    itemId: itemReadableId,
    itemReadableId,
    description: itemReadableId,
    unitOfMeasureCode: "EA",
    quantity,
    methodType,
    replenishmentSystem,
    isPickDescendant
  });

  // The shape of EPS-001 in the satellite dataset.
  const tree = [
    {
      ...row("root", "", "EPS-001", 1, "Make to Order", "Make"),
      parentMaterialId: null
    },
    row("saw", "root", "SAW-001", 2, "Make to Order", "Make"),
    row("cell", "saw", "MAT-GAAS-CELL", 64),
    row("tape1", "saw", "MAT-KAPTON", 2.5),
    row("bat", "root", "BAT-LIION-48V", 1),
    row("tape2", "root", "MAT-KAPTON", 1)
  ];
  const lines = getRfqLinesFromMethod(tree, "root", "EPS-001");
  const line = (id: string) => lines.find((l) => l.itemId === id);

  it("adds up repeats and names each parent", () => {
    expect(line("MAT-KAPTON")?.quantity).toBe(6);
    expect(line("MAT-KAPTON")?.usedIn).toEqual(["SAW-001", "EPS-001"]);
  });

  it("leaves out a line with no quantity, and what is under it", () => {
    const result = getRfqLinesFromMethod(
      [
        row("zero", "root", "OPTION-A", 0),
        row("asm", "root", "ASM-OFF", 0, "Make to Order", "Make"),
        row("inner", "asm", "BOLT", 4)
      ],
      "root",
      "TOP"
    );
    expect(result).toEqual([]);
  });

  it("lists a Make to Order line with no method that can be bought", () => {
    const result = getRfqLinesFromMethod(
      [row("bought", "root", "BOUGHT", 2, "Make to Order", "Buy and Make")],
      "root",
      "TOP"
    );
    expect(result.map((l) => l.itemId)).toEqual(["BOUGHT"]);
  });

  it("skips a stocked part that is only made, and its contents", () => {
    const result = getRfqLinesFromMethod(
      [
        row("sub", "root", "SUB-1", 1, "Pull from Inventory", "Make"),
        row("inner", "sub", "INNER-1", 1, "Pull from Inventory", "Buy", true)
      ],
      "root",
      "TOP"
    );
    expect(result).toEqual([]);
  });
});

describe("toPurchaseQuantity", () => {
  it("rounds up to whole purchase units", () => {
    expect(toPurchaseQuantity(45, 10)).toBe(5);
    expect(toPurchaseQuantity(40, 10)).toBe(4);
  });

  it("keeps a fraction in the inventory unit, without float noise", () => {
    expect(toPurchaseQuantity(0.1 * 3, 1)).toBe(0.3);
  });
});

describe("groupRequestQuoteLines", () => {
  const line = (itemId: string, supplierIds: string[]) => ({
    itemId,
    quantity: 1,
    supplierIds
  });

  it("keeps a line's suppliers together, in any order", () => {
    const groups = groupRequestQuoteLines([
      line("A", ["s1", "s2"]),
      line("B", ["s2", "s1"])
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.supplierIds).toEqual(["s1", "s2"]);
  });
});

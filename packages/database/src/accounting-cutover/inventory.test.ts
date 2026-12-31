// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  type CutoverInventoryItem,
  cutoverInventoryValue,
  inventoryValueByAccount,
  openingUnitCost
} from "./inventory";

const item = (
  itemId: string,
  quantity: number,
  unitCost: number,
  inventoryAccountId: string
): CutoverInventoryItem => ({
  itemId,
  readableId: itemId,
  name: itemId,
  quantity,
  unitCost,
  layerUnitCost: null,
  costOverridden: false,
  costingMethod: "Average",
  inventoryAccountId
});

describe("openingUnitCost", () => {
  const costs = { layerUnitCost: 4, unitCost: 10, standardCost: 7 };

  it("opens a FIFO item at the typed cost", () => {
    expect(
      openingUnitCost({ ...costs, costingMethod: "FIFO", typedUnitCost: 2.5 })
    ).toEqual({ unitCost: 2.5, costOverridden: true });
  });

  it("opens a LIFO item with no typed cost at its layer cost", () => {
    expect(
      openingUnitCost({ ...costs, costingMethod: "LIFO", typedUnitCost: null })
    ).toEqual({ unitCost: 4, costOverridden: false });
  });

  it("opens an Average item at its unit cost and ignores a typed cost", () => {
    expect(
      openingUnitCost({
        ...costs,
        costingMethod: "Average",
        typedUnitCost: 2.5
      })
    ).toEqual({ unitCost: 10, costOverridden: false });
  });

  it("opens a Standard item at its standard cost and ignores a typed cost", () => {
    expect(
      openingUnitCost({
        ...costs,
        costingMethod: "Standard",
        typedUnitCost: 2.5
      })
    ).toEqual({ unitCost: 7, costOverridden: false });
  });
});

describe("cutoverInventoryValue", () => {
  it("gives an item with no stock on hand no value", () => {
    expect(cutoverInventoryValue({ quantity: 0, unitCost: 10 })).toBe(0);
    expect(cutoverInventoryValue({ quantity: -2, unitCost: 10 })).toBe(0);
  });

  it("preserves exact surviving layer extended cost on repeating decimals unless overridden", () => {
    // 7 units costing $10.00 total: round(10/7) = 1.42857 -> 7 * 1.42857 = 9.99999,
    // whereas exact layerValue keeps $10.00 without a 0.00001 rounding drift.
    expect(
      cutoverInventoryValue({
        quantity: 7,
        unitCost: 1.42857,
        costOverridden: false,
        layerValue: 10
      })
    ).toBe(10);
    expect(
      cutoverInventoryValue({
        quantity: 7,
        unitCost: 2,
        costOverridden: true,
        layerValue: 10
      })
    ).toBe(14);
  });
});

describe("inventoryValueByAccount", () => {
  it("sums the item values per account and leaves out an empty account", () => {
    expect(
      inventoryValueByAccount([
        item("a", 1, 0.1, "raw"),
        item("b", 1, 0.2, "raw"),
        item("c", 2, 5, "finished"),
        item("d", 0, 7, "empty")
      ])
    ).toEqual([
      // 0.1 + 0.2 is 0.30000000000000004 until the sum is rounded.
      { accountId: "raw", value: 0.3 },
      { accountId: "finished", value: 10 }
    ]);
  });
});

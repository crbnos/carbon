// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  type ItemScanMaterial,
  itemScanTotals,
  parseItemCode,
  planItemScanIssue
} from "./itemScan";

describe("parseItemCode", () => {
  it.each([
    ["https://erp.example.app/x/part/item_HZpd242", "item_HZpd242"],
    ["https://other-origin.test/x/material/item_1/details", "item_1"],
    ["https://erp.example.app/x/tool/item_2?tab=x", "item_2"],
    ["https://erp.example.app/x/consumable/item_3", "item_3"]
  ])("reads the item of %s", (input, itemId) => {
    expect(parseItemCode(input)).toBe(itemId);
  });

  it.each([
    "item_HZpd242",
    "https://mes.example.app/x/traveler/te_1",
    "https://erp.example.app/x/part/",
    "https://erp.example.app/x/job/job_1"
  ])("ignores %s", (input) => {
    expect(parseItemCode(input)).toBeNull();
  });
});

const base = (overrides: Partial<ItemScanMaterial> = {}): ItemScanMaterial => ({
  id: "m1",
  jobOperationId: "op1",
  quantity: 1,
  estimatedQuantity: 5,
  quantityIssued: 0,
  itemType: "Part",
  methodType: "Pull from Inventory",
  requiresBatchTracking: false,
  requiresSerialTracking: false,
  ...overrides
});

describe("planItemScanIssue", () => {
  it("issues one piece of an untracked material for each scan", () => {
    const material = base({ quantityIssued: 2 });
    expect(planItemScanIssue([material], "op1")).toEqual({
      kind: "untracked",
      material,
      quantity: 1
    });
  });

  it("issues one piece of a batch material for each scan", () => {
    const material = base({ requiresBatchTracking: true, quantityIssued: 2 });
    expect(planItemScanIssue([material], "op1")).toEqual({
      kind: "batch",
      material,
      quantity: 1
    });
  });

  it.each(["Material", "Consumable"])(
    "issues all a job still needs of a %s in one scan",
    (itemType) => {
      const material = base({
        itemType,
        estimatedQuantity: 96,
        quantityIssued: 10
      });
      expect(planItemScanIssue([material], "op1")).toEqual({
        kind: "untracked",
        material,
        quantity: 86
      });
    }
  );

  it.each([
    base({ requiresSerialTracking: true }),
    base({ methodType: "Make to Order" })
  ])("leaves a serial or made part to the Issue dialog", (material) => {
    expect(planItemScanIssue([material], "op1")).toEqual({
      kind: "dialog",
      material
    });
  });

  it("issues nothing once the job has all of the item", () => {
    expect(planItemScanIssue([base({ quantityIssued: 5 })], "op1")).toEqual({
      kind: "full"
    });
  });
});

describe("itemScanTotals", () => {
  it("counts every line of the item a scan can fill", () => {
    expect(
      itemScanTotals(
        [
          base({ estimatedQuantity: 2, quantityIssued: 2 }),
          base({ id: "m2", jobOperationId: null, estimatedQuantity: 3 }),
          base({ id: "m3", jobOperationId: "op2", estimatedQuantity: 50 })
        ],
        "op1"
      )
    ).toEqual({ required: 5, issued: 2 });
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { motor } from "./data/motor/index.ts";
import type { Dataset, InventoryData, TrackedStockSpec } from "./types.ts";
import { validateDataset } from "./validate.ts";

// A copy of motor with its inventory patched. Only the touched
// sections are copied: the dataset holds functions structuredClone refuses.
const withInventory = (patch: Partial<InventoryData>): Dataset => ({
  ...motor,
  inventory: { ...motor.inventory, ...patch }
});

const violationsOn = (dataset: Dataset, field: string) =>
  validateDataset(dataset).filter((v) => v.includes(field));

const withTracked = (item: string, patch: Partial<TrackedStockSpec>) =>
  withInventory({
    onHandTracked: motor.inventory.onHandTracked.map((tracked) =>
      tracked.item === item ? { ...tracked, ...patch } : tracked
    )
  });

describe("line-flow validation", () => {
  it("accepts motor as it ships", () => {
    expect(validateDataset(motor)).toEqual([]);
  });

  it("refuses a tracked item's opening stock on a shelf no tracked entry names", () => {
    const violations = violationsOn(
      withInventory({
        openingStock: [
          ...motor.inventory.openingStock,
          { item: "MAG-NDFB-38", qty: 12, shelf: "A1-L3" }
        ]
      }),
      "no inventory.onHandTracked entry"
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(
      '"MAG-NDFB-38": Batch-tracked stock at "A1-L3"'
    );
  });

  // Joined as "item @ shelf", these two would share one key.
  it("never lets another item's tracked entry cover an item's opening stock", () => {
    const violations = violationsOn(
      withInventory({
        openingStock: [
          ...motor.inventory.openingStock,
          { item: "MAG-NDFB-38", qty: 12, shelf: "Zone @ Rack" }
        ],
        onHandTracked: [
          ...motor.inventory.onHandTracked,
          {
            item: "MAG-NDFB-38 @ Zone",
            shelf: "Rack",
            entities: [{ readableId: "LOT-JOINED", quantity: 12 }]
          }
        ]
      }),
      "no inventory.onHandTracked entry"
    );
    expect(violations).toEqual([
      'inventory.openingStock "MAG-NDFB-38": Batch-tracked stock at "Zone @ Rack" has no inventory.onHandTracked entry with that shelf'
    ]);
  });

  it("refuses a tracked item's opening stock when its tracked entry has no shelf", () => {
    const violations = violationsOn(
      withTracked("ENC-INC-2048", { shelf: undefined }),
      "no inventory.onHandTracked entry"
    );
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain(
      '"ENC-INC-2048": Serial-tracked stock at "A1-L3"'
    );
  });
});

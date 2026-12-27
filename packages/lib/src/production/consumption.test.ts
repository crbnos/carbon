// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  type ConsumptionLine,
  isBackflushed,
  materialConsumption
} from "./consumption";

const line = (overrides: Partial<ConsumptionLine> = {}): ConsumptionLine => ({
  itemType: "Part",
  methodType: "Pull from Inventory",
  itemTrackingType: null,
  kit: false,
  storageUnitIds: ["su_1"],
  operationId: "op_2",
  ...overrides
});

describe("materialConsumption", () => {
  it("a Serial or Batch line is scanned at its operation", () => {
    for (const itemTrackingType of ["Serial", "Batch"]) {
      const result = materialConsumption(line({ itemTrackingType }), "op_1");
      expect(result.tracking).toBe(itemTrackingType);
      expect(result.consumption).toEqual({ type: "scan" });
      expect(result.at).toEqual({ operationId: "op_2", byDefault: false });
      expect(isBackflushed(line({ itemTrackingType }))).toBe(false);
    }
  });

  it("a Make to Order line is made in the job and never drawn from stock", () => {
    const made = line({ methodType: "Make to Order" });
    const result = materialConsumption(made, "op_1");
    expect(result.consumption).toEqual({ type: "made" });
    expect(result.source).toEqual({ type: "make", issuesPartsHere: false });
    expect(isBackflushed(made)).toBe(false);
  });

  it("a Non-Inventory line is marked issued with no stock movement", () => {
    const nonInventory = line({ itemTrackingType: "Non-Inventory" });
    const result = materialConsumption(nonInventory, "op_1");
    expect(result.tracking).toBe("Non-Inventory");
    expect(result.consumption).toEqual({ type: "noStock" });
    expect(isBackflushed(nonInventory)).toBe(true);
  });

  it("an item type other than Material, Part or Consumable is never issued", () => {
    const tool = line({ itemType: "Tool" });
    expect(materialConsumption(tool, "op_1").consumption).toEqual({
      type: "notIssued"
    });
    expect(isBackflushed(tool)).toBe(false);
  });

  it("an untracked line with an operation is backflushed at that operation", () => {
    const untracked = line({ itemTrackingType: "Inventory" });
    const result = materialConsumption(untracked, "op_1");
    expect(result.tracking).toBe("Inventory");
    expect(result.consumption).toEqual({ type: "backflush" });
    expect(result.source).toEqual({ type: "pick", storageUnitIds: ["su_1"] });
    expect(result.at).toEqual({ operationId: "op_2", byDefault: false });
    expect(isBackflushed(untracked)).toBe(true);
  });

  it("an untracked line with no operation is backflushed at the first operation by default, and nowhere when there is none", () => {
    const loose = line({ itemTrackingType: null, operationId: null });
    expect(materialConsumption(loose, "op_1")).toMatchObject({
      tracking: "Inventory",
      consumption: { type: "backflush" },
      at: { operationId: "op_1", byDefault: true }
    });
    expect(materialConsumption(loose, null).at).toBeNull();
  });
});

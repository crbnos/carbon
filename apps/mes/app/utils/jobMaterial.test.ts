// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { JobMaterial } from "#/services/types";
import { canScrapParts, materialForItem } from "./jobMaterial";

const material = (id: string, itemId: string, jobOperationId: string) =>
  ({ id, itemId, jobOperationId }) as JobMaterial;

describe("materialForItem", () => {
  const materials = [
    material("m1", "bolt", "op-other"),
    material("m2", "bolt", "op-this"),
    material("m3", "nut", "op-other")
  ];

  it("prefers the material this operation consumes", () => {
    expect(materialForItem(materials, "bolt", "op-this")?.id).toBe("m2");
  });

  it("falls back to the job's first material for the item", () => {
    expect(materialForItem(materials, "nut", "op-this")?.id).toBe("m3");
  });

  it("finds nothing for a part the job does not use", () => {
    expect(materialForItem(materials, "washer", "op-this")).toBeNull();
  });
});

describe("canScrapParts", () => {
  const stock = (fields: Partial<JobMaterial>) =>
    ({
      methodType: "Pull from Inventory",
      requiresBatchTracking: false,
      requiresSerialTracking: false,
      quantityIssued: 0,
      ...fields
    }) as JobMaterial;

  it("offers untracked stock before any is issued", () => {
    expect(canScrapParts(stock({}))).toBe(true);
  });

  it("offers a batch-tracked material only once a batch is issued", () => {
    expect(canScrapParts(stock({ requiresBatchTracking: true }))).toBe(false);
    expect(
      canScrapParts(stock({ requiresBatchTracking: true, quantityIssued: 1 }))
    ).toBe(true);
  });

  it("never offers a part made for the job", () => {
    expect(canScrapParts(stock({ methodType: "Make to Order" }))).toBe(false);
  });
});

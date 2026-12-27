// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import type { KitPartUsedHere } from "#/services/operations.service";
import { kitPartsByStep, withKitPartsUsedHere } from "./kitParts";

const via = {
  kitMaterialId: "kit-line",
  kitReadableId: "DF-1500",
  kitOperationId: "op-1",
  kitOperationOrder: 1
};

const screws: KitPartUsedHere = {
  itemId: "screw",
  quantity: 60,
  jobOperationStepIds: ["step-1", "step-2"],
  stepNumbers: [1, 2],
  perStep: { "step-1": 4, "step-2": 2 },
  via
};
const feet: KitPartUsedHere = {
  itemId: "foot",
  quantity: 40,
  jobOperationStepIds: ["step-2"],
  stepNumbers: [2],
  perStep: { "step-2": 4 },
  via
};
const items = [
  { id: "screw", name: "Screw", readableIdWithRevision: "DF-1510" },
  { id: "foot", name: "Foot", readableIdWithRevision: "DF-1520" }
];

describe("kitPartsByStep", () => {
  it("lists each kit part under every step that uses it, with that step's quantity per unit", () => {
    const byStep = kitPartsByStep([screws, feet], items, 10);
    expect(byStep.get("step-1")).toEqual([
      {
        key: "kit-line:screw",
        name: "Screw",
        readableId: "DF-1510",
        quantity: 4,
        kitReadableId: "DF-1500",
        kitOperationOrder: 1,
        units: 10
      }
    ]);
    expect(
      byStep.get("step-2")?.map((row) => [row.readableId, row.quantity])
    ).toEqual([
      ["DF-1510", 2],
      ["DF-1520", 4]
    ]);
  });
});

describe("withKitPartsUsedHere", () => {
  it("is one promise for the same loader promises, so a suspended render that runs again waits on it", async () => {
    const procedure = Promise.resolve({ attributes: [] as string[] });
    const materials = Promise.resolve({ kitPartsUsedHere: [screws] });
    const first = withKitPartsUsedHere(procedure, materials);
    expect(withKitPartsUsedHere(procedure, materials)).toBe(first);
    expect(await first).toEqual({ attributes: [], kitPartsUsedHere: [screws] });
    // A reload brings new promises, and with them a new answer.
    expect(
      withKitPartsUsedHere(Promise.resolve({ attributes: [] }), materials)
    ).not.toBe(first);
  });

  it("shows the steps without kit parts when the materials fail to load", async () => {
    const failed = Promise.reject(new Error("down"));
    await expect(
      withKitPartsUsedHere(Promise.resolve({ attributes: [] }), failed)
    ).resolves.toEqual({ attributes: [], kitPartsUsedHere: [] });
  });
});

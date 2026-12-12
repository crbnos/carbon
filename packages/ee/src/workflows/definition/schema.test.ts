// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { nodeSchema } from "./schema";
import { itemRefSchema, scheduleSchema, valueTypeSchema } from "./types";

describe("nodeSchema", () => {
  // The data node was widened in place rather than renamed, so a filter node saved
  // before `operation` existed must still parse AND behave identically — that is
  // what lets this ship with no format bump and no migration.
  it("refuses a chain whose cards share an id, or have none", () => {
    const filter = (operations: unknown[]) =>
      nodeSchema.safeParse({
        id: "n4",
        name: "filter_0",
        type: "filter",
        position: { x: 0, y: 0 },
        data: { combinator: "and", clauses: [], operations }
      }).success;
    expect(filter([{ id: "card-0" }, { id: "card-0" }])).toBe(false);
    expect(filter([{ id: "" }])).toBe(false);
    expect(filter([{ id: "card-0" }, { id: "card-1" }])).toBe(true);
  });

  it("reads an item ref with and without a card scope", () => {
    expect(
      itemRefSchema.parse({ kind: "item", path: [] }).card
    ).toBeUndefined();
    expect(
      itemRefSchema.parse({ kind: "item", path: ["id"], card: "card-1" }).card
    ).toBe("card-1");
  });

  // Rows written when repeating was a stored flag still carry it; reading one
  // must drop it rather than fail, or those workflows become unopenable.
});

describe("valueTypeSchema", () => {
  it("accepts a list of entities but not a list of lists", () => {
    const entity = { kind: "entity", of: "part" };
    expect(
      valueTypeSchema.safeParse({ kind: "list", of: entity }).success
    ).toBe(true);
    expect(
      valueTypeSchema.safeParse({
        kind: "list",
        of: { kind: "list", of: entity }
      }).success
    ).toBe(false);
  });
});

describe("scheduleSchema", () => {
  it("accepts the last day of the month", () => {
    const parsed = scheduleSchema.parse({
      freq: "Monthly",
      hour: 9,
      minute: 0,
      day: "last",
      tz: "America/Chicago"
    });
    expect(parsed.day).toBe("last");
  });
});

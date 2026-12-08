// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import { itemKeyFor, planBatch } from "./batch";
import { entityValue, listValue, primitiveValue } from "./values";

describe("planBatch", () => {
  it("slices past the cap and reports what was left out", () => {
    const list = listValue(
      { kind: "entity", of: "part" },
      Array.from({ length: 150 }, (_, i) => entityValue("part", `p${i}`))
    ).value;
    // listValue already caps, so build the oversized list directly.
    const oversized = {
      ...list,
      items: Array.from({ length: 150 }, (_, i) => entityValue("part", `p${i}`))
    };
    const { items, dropped } = planBatch(oversized);
    expect(items).toHaveLength(100);
    expect(dropped).toBe(50);
  });

  it("treats a single value as one turn", () => {
    expect(planBatch(entityValue("part", "p1"))).toEqual({
      items: [entityValue("part", "p1")],
      dropped: 0
    });
  });
});

describe("itemKeyFor", () => {
  it("uses a record's own id", () => {
    expect(itemKeyFor(entityValue("part", "p1"))).toBe("p1");
    expect(itemKeyFor(entityValue("job", "p1"))).toBe("p1");
  });

  it("differs for different values", () => {
    expect(itemKeyFor(primitiveValue("number", 1))).not.toBe(
      itemKeyFor(primitiveValue("number", 2))
    );
  });

  // Stored with a run, to match an item to its turn on a retry.
  it("is the same hash for the same value", () => {
    expect(itemKeyFor(primitiveValue("string", "acme"))).toBe(
      "h:669420590311064b"
    );
  });
});

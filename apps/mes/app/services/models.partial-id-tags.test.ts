// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { MAX_PARTIAL_ID_TAG_REMARKS } from "#/utils/partialIdTags";
import { partialIdTagsValidator } from "./models";

const save = (remarks: string) =>
  partialIdTagsValidator.safeParse({
    saveKey: "8f14e45f-ceea-4e7a-9d0b-5b2f1c3a7e21",
    productionQuantityId: "pq_1",
    jobOperationId: "op_1",
    lines: [{ quantity: 1, remarks }]
  }).success;

describe("partialIdTagsValidator", () => {
  // The label prints two lines of remarks; more would be cut off the tag.
  it("takes remarks of the longest length a tag prints", () => {
    expect(save("a".repeat(MAX_PARTIAL_ID_TAG_REMARKS))).toBe(true);
  });

  it("refuses remarks one character longer", () => {
    expect(save("a".repeat(MAX_PARTIAL_ID_TAG_REMARKS + 1))).toBe(false);
  });

  // A tag's quantity is stored and printed at the internal scale, like every
  // other quantity: 0.1 + 0.2 is not saved as 0.30000000000000004.
  it("rounds a line's quantity to the internal scale", () => {
    const parsed = partialIdTagsValidator.parse({
      saveKey: "8f14e45f-ceea-4e7a-9d0b-5b2f1c3a7e21",
      productionQuantityId: "pq_1",
      jobOperationId: "op_1",
      lines: [{ quantity: 0.1 + 0.2 }, { quantity: 1.234567 }]
    });
    expect(parsed.lines.map((line) => line.quantity)).toEqual([0.3, 1.23457]);
  });

  it("refuses a line whose quantity rounds to nothing", () => {
    expect(
      partialIdTagsValidator.safeParse({
        saveKey: "8f14e45f-ceea-4e7a-9d0b-5b2f1c3a7e21",
        productionQuantityId: "pq_1",
        jobOperationId: "op_1",
        lines: [{ quantity: 0.000001 }]
      }).success
    ).toBe(false);
  });

  // A tag is evidence of one log: the route checks the log it names.
  it.each([
    ["names no log", undefined],
    ["names an empty log", ""],
    ["names a null log", null]
  ])("refuses a save that %s", (_case, productionQuantityId) => {
    expect(
      partialIdTagsValidator.safeParse({
        saveKey: "8f14e45f-ceea-4e7a-9d0b-5b2f1c3a7e21",
        productionQuantityId,
        jobOperationId: "op_1",
        lines: [{ quantity: 1 }]
      }).success
    ).toBe(false);
  });
});

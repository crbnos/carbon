// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { MAX_PARTIAL_ID_TAG_REMARKS } from "#/utils/partialIdTags";
import { partialIdTagsValidator } from "./models";

const save = (remarks: string) =>
  partialIdTagsValidator.safeParse({
    saveKey: "8f14e45f-ceea-4e7a-9d0b-5b2f1c3a7e21",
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
});

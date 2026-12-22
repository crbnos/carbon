// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { comparePartialIdTagsForPrint } from "./partial-id-tag-label.server";

const tag = (
  id: string,
  createdAt: string,
  saveKey: string | null,
  containerNumber: number
) => ({ id, createdAt, saveKey, containerNumber });

describe("comparePartialIdTagsForPrint", () => {
  it("keeps each save's tags together when two saves share a createdAt", () => {
    const at = "2026-12-22T10:00:00+00:00";
    const tags = [
      tag("a", at, "save-b", 1),
      tag("b", at, "save-a", 2),
      tag("c", at, "save-b", 2),
      tag("d", at, "save-a", 1)
    ];
    expect(tags.sort(comparePartialIdTagsForPrint).map((t) => t.id)).toEqual([
      "d",
      "b",
      "a",
      "c"
    ]);
  });
});

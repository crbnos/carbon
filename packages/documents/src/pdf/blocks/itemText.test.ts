// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { breakIdWord, breakLongItemWord } from "./itemText";

describe("breakLongItemWord", () => {
  it("keeps a part number that fits the title column whole", () => {
    expect(breakLongItemWord("BAT-LIION-48V")).toEqual(["BAT-LIION-48V"]);
    expect(breakLongItemWord("x".repeat(16))).toEqual(["x".repeat(16)]);
  });

  it("breaks a run with no separator every 16 characters", () => {
    const run = "A".repeat(20);
    expect(breakLongItemWord(`${run}-B`)).toEqual([
      "A".repeat(16),
      "AAAA-",
      "",
      "B"
    ]);
  });
});

describe("breakIdWord", () => {
  it("keeps a short id with no separator whole", () => {
    expect(breakIdWord("SN0041")).toEqual(["SN0041"]);
  });

  it("breaks a long run with no separator between any two characters", () => {
    expect(breakIdWord("ABCDEFGHI")).toEqual([
      "A",
      "",
      "B",
      "",
      "C",
      "",
      "D",
      "",
      "E",
      "",
      "F",
      "",
      "G",
      "",
      "H",
      "",
      "I"
    ]);
  });
});

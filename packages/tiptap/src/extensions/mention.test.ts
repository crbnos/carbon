// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { type MentionSuggestion, rankMentionSuggestions } from "./mention";

const part = (
  id: string,
  label: string,
  helper: string,
  group = "All items"
): MentionSuggestion => ({ id, label, helper, group });

const items = [
  part("plate", "Aluminum 7075-T651 Plate", "MAT-AL7075-PLT", "Materials"),
  part("m4", "M4 x 8 Titanium Fastener", "FST-M4-TI", "Materials"),
  part("m6", "M6 x 10 A286 Fastener", "FST-M6-A286"),
  part("ti-sheet", "Titanium Sheet", "MAT-TI-SHT"),
  part("bearing", "Deep Groove Ball Bearing", "BRG-6201")
];

const ids = (query: string) =>
  rankMentionSuggestions(items, query).map((item) => item.id);

describe("rankMentionSuggestions", () => {
  it("lists every section in order when nothing is typed", () => {
    expect(ids("")).toEqual(["plate", "m4", "m6", "ti-sheet", "bearing"]);
  });

  it("finds a part by a word in the middle of its name", () => {
    expect(ids("titanium")).toEqual(["m4", "ti-sheet"]);
  });

  it("finds a part by its part number", () => {
    expect(ids("brg")).toEqual(["bearing"]);
  });

  it("needs every word typed, in any order", () => {
    expect(ids("fastener m4")).toEqual(["m4"]);
    expect(ids("m4 x 8")).toEqual(["m4"]);
  });

  it("keeps the method's materials ahead of other items", () => {
    expect(ids("fastener")).toEqual(["m4", "m6"]);
  });

  it("ranks a name that starts with the query above one that contains it", () => {
    const sheets = [
      part("a", "Spring Steel Sheet", "MAT-SS"),
      part("b", "Sheet Metal Screw", "FST-SMS")
    ];
    expect(
      rankMentionSuggestions(sheets, "sheet").map((item) => item.id)
    ).toEqual(["b", "a"]);
  });

  it("finds nothing for text no part contains", () => {
    expect(ids("then torque to spec")).toEqual([]);
  });

  it("caps the list", () => {
    const many = Array.from({ length: 80 }, (_, i) =>
      part(`p${i}`, `Part ${i}`, `P-${i}`)
    );
    expect(rankMentionSuggestions(many, "part")).toHaveLength(50);
  });
});

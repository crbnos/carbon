// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getSchema } from "@tiptap/core";
import { EditorState } from "@tiptap/pm/state";
import StarterKit from "@tiptap/starter-kit";
import { describe, expect, it } from "vitest";
import { mentionAttrs } from "../components/mention-list";
import {
  createMentionExtension,
  createMentionSuggestion,
  type MentionSuggestion,
  rankMentionSuggestions
} from "./mention";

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

describe("when the mention menu may open, with spaces allowed", () => {
  const schema = getSchema([
    StarterKit,
    createMentionExtension({ name: "mention", char: "@", items })
  ]);
  const { allow } = createMentionSuggestion({
    char: "@",
    items,
    allowSpaces: true
  });

  // The range the suggestion plugin hands over: from the `@` to the caret at
  // the end of the block.
  const opens = (block: "paragraph" | "codeBlock", text: string) => {
    const doc = schema.node("doc", null, [
      schema.node(block, null, schema.text(text))
    ]);
    const state = EditorState.create({ schema, doc });
    return allow!({
      editor: undefined as never,
      state,
      range: { from: 1 + text.indexOf("@"), to: 1 + text.length }
    });
  };

  it("opens for a part name with spaces in it", () => {
    expect(opens("paragraph", "Fit the @m4 x 8")).toBe(true);
  });

  // "10" is in a part name, so only the space keeps the menu shut.
  it("stays shut when a space follows the trigger, as in a torque spec", () => {
    expect(opens("paragraph", "Torque @ 10")).toBe(false);
  });

  it("closes once text with a space matches no part", () => {
    expect(opens("paragraph", "Fit the @m4 then torque")).toBe(false);
  });

  it("stays shut in a code block, which cannot hold a part link", () => {
    expect(opens("codeBlock", "@m4")).toBe(false);
  });
});

describe("the link a picked suggestion inserts", () => {
  it("keeps the label the suggestion gives for the link, not the menu's", () => {
    expect(
      mentionAttrs({
        id: "rw",
        label: "Reaction Wheel",
        helper: "RW-010",
        chipLabel: "RW-010 · Reaction Wheel"
      })
    ).toEqual({ id: "rw", label: "RW-010 · Reaction Wheel" });
  });

  it("uses the menu's label when the suggestion gives none for the link", () => {
    expect(mentionAttrs(part("plate", "Plate", "MAT-PLT"))).toEqual({
      id: "plate",
      label: "Plate"
    });
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { linkPartMentions, partMentionRefs, TiptapText } from "./markdown";

describe("TiptapText format: text", () => {
  it("makes each line a paragraph and **text** bold", () => {
    expect(
      TiptapText("Tap with **TiN-coated** tap.\n\nChase a ** b", {
        format: "text"
      }).toDocument()
    ).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Tap with " },
            { type: "text", text: "TiN-coated", marks: [{ type: "bold" }] },
            { type: "text", text: " tap." }
          ]
        },
        { type: "paragraph" },
        { type: "paragraph", content: [{ type: "text", text: "Chase a ** b" }] }
      ]
    });
  });
});

describe("part mentions", () => {
  const RW = { id: "item_rw", label: "Reaction Wheel" };
  const mention = (part: { id: string; label: string }) => ({
    type: "mention",
    attrs: { id: part.id, label: part.label, mentionSuggestionChar: "@" }
  });

  it("names each part a text refers to once, in order", () => {
    const doc = TiptapText(
      "Mount four @[RW-010] wheels, then @[ST-050].\n\nCheck @[RW-010] spins."
    ).toDocument();
    expect(partMentionRefs(doc)).toEqual(["RW-010", "ST-050"]);
  });

  it("reads blank brackets as text, not as a part number", () => {
    const doc = TiptapText("Tick @[ ] when done.").toDocument();
    expect(partMentionRefs(doc)).toEqual([]);
  });

  it("leaves a part number in code as code", () => {
    const doc = TiptapText(
      "Type `@[RW-010]` to link a part.\n\n```\n@[ST-050]\n```"
    ).toDocument();
    expect(partMentionRefs(doc)).toEqual([]);
  });

  it("links a known part where it was written, keeping the text around it", () => {
    const doc = TiptapText("Mount four @[RW-010] wheels.").toDocument();
    expect(linkPartMentions(doc, new Map([["RW-010", RW]]))).toEqual({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [
            { type: "text", text: "Mount four " },
            mention(RW),
            { type: "text", text: " wheels." }
          ]
        }
      ]
    });
  });

  it("links a part inside a list item and keeps marks on the text beside it", () => {
    const doc = TiptapText("- **Torque** @[RW-010]").toDocument();
    expect(linkPartMentions(doc, new Map([["RW-010", RW]]))).toEqual({
      type: "doc",
      content: [
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [
                {
                  type: "paragraph",
                  content: [
                    { type: "text", text: "Torque", marks: [{ type: "bold" }] },
                    { type: "text", text: " " },
                    mention(RW)
                  ]
                }
              ]
            }
          ]
        }
      ]
    });
  });

  it("leaves a part number it was not given as text", () => {
    const doc = TiptapText("Mount @[RW-999].").toDocument();
    expect(linkPartMentions(doc, new Map([["RW-010", RW]]))).toEqual(doc);
  });
});

describe("TiptapText reads stored values", () => {
  const doc = {
    type: "doc",
    content: [{ type: "paragraph", content: [{ type: "text", text: "hi" }] }]
  };

  it("passes a document through", () => {
    expect(TiptapText(doc).toDocument()).toBe(doc);
  });
});

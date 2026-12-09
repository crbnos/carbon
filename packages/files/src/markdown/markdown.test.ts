// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { TiptapText } from "./markdown";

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

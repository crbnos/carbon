// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { scarValidator } from "~/modules/quality/quality.models";
import { digitalQuoteResponse } from "./purchasing.digital-quote.$id";

// Both endpoints are unauthenticated, and what they store is opened by a
// signed-in user.
const parsers: [string, (json: string) => { success: boolean; doc?: any }][] = [
  [
    "SCAR task notes",
    (content) => {
      const result = scarValidator.safeParse({
        taskId: "t1",
        type: "action",
        supplierId: "s1",
        content
      });
      return { success: result.success, doc: result.data?.content };
    }
  ],
  [
    "digital supplier quote notes",
    (notes) => {
      const result = digitalQuoteResponse.safeParse({
        intent: "updateNotes",
        lineId: "l1",
        notes
      });
      return {
        success: result.success,
        doc:
          result.data?.intent === "updateNotes" ? result.data.notes : undefined
      };
    }
  ]
];

const paragraph = {
  type: "paragraph",
  content: [{ type: "text", text: "Reworked", marks: [{ type: "bold" }] }]
};
const embed = (html: string) => ({
  type: "htmlContent",
  attrs: { html, type: "loom" }
});
const nested = (...content: unknown[]) => ({
  type: "doc",
  content: [paragraph, { type: "blockquote", content }]
});
const loom = '<iframe src="https://www.loom.com/embed/abc"></iframe>';
const hostile = nested(
  embed(`<img src=x onerror="alert(1)">${loom}`),
  embed("<script>alert(1)</script>")
);
const safe = nested(embed(loom), { type: "paragraph" });

describe.each(parsers)("%s", (_name, parse) => {
  it("keeps rich text and allowed players, and nothing else", () => {
    expect(parse(JSON.stringify(hostile))).toEqual({
      success: true,
      doc: safe
    });
  });

  it("is not passed by a document encoded twice", () => {
    expect(parse(JSON.stringify(JSON.stringify(hostile))).doc).toEqual(safe);
  });

  it("refuses JSON that is not a document", () => {
    expect(parse(JSON.stringify(embed(loom))).success).toBe(false);
    expect(parse("[1]").success).toBe(false);
    expect(parse("{not json").success).toBe(false);
  });

  it("leaves the notes alone when none are sent", () => {
    expect(parse("")).toEqual({ success: true, doc: undefined });
  });
});

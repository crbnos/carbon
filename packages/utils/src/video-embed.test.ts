// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { parseVideoEmbed, sanitizeVideoEmbeds } from "./video-embed";

const iframe = (src: string) => `<iframe src="${src}"></iframe>`;
const LOOM = "https://www.loom.com/embed/abc123";
const YOUTUBE = "https://www.youtube.com/embed/a_b-C9";
const node = (html: unknown, type: unknown = "loom") => ({
  type: "htmlContent",
  attrs: { html, type }
});

describe("parseVideoEmbed", () => {
  it("reads the player out of the markup around it", () => {
    expect(parseVideoEmbed(`<div>${iframe(LOOM)}</div>`)).toEqual({
      src: LOOM,
      type: "loom"
    });
    expect(
      parseVideoEmbed(`${iframe("https://evil.test/")}${iframe(YOUTUBE)}`)
    ).toEqual({ src: YOUTUBE, type: "youtube" });
  });

  it.each([
    "https://evil.test/embed/abc",
    "javascript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "http://www.loom.com/embed/abc",
    "//www.loom.com/embed/abc",
    "https://www.loom.com.evil.test/embed/abc",
    "https://www.loom.com@evil.test/embed/abc",
    "https://evil.test/?u=https://www.loom.com/embed/abc",
    "https://wwwxloom.com/embed/abc",
    "https://www.youtube.com/redirect?q=evil",
    "https://www.youtube.com/embed/../redirect",
    "https://www.youtube.com/embed/abc?origin=evil",
    "https://www.youtube.com/embed/"
  ])("refuses %s", (src) => {
    expect(parseVideoEmbed(iframe(src))).toBeNull();
  });

  it.each([undefined, null, 1, true, {}, [iframe(LOOM)], ""])(
    "refuses a malformed value: %j",
    (html) => {
      expect(parseVideoEmbed(html)).toBeNull();
    }
  );
});

describe("sanitizeVideoEmbeds", () => {
  it("rebuilds embeds at any depth and keeps the rest of the document", () => {
    const text = {
      type: "paragraph",
      content: [{ type: "text", text: "<b>hi</b>", marks: [{ type: "bold" }] }]
    };
    const nested = (...content: unknown[]) => ({
      type: "doc",
      content: [
        text,
        {
          type: "bulletList",
          content: [
            {
              type: "listItem",
              content: [text, { type: "blockquote", content }]
            }
          ]
        }
      ]
    });
    expect(
      sanitizeVideoEmbeds(
        nested(
          {
            ...node(`<img src=x onerror=alert(1)>${iframe(LOOM)}`, "<svg>"),
            content: [node("<script>")]
          },
          node("<img src=x onerror=alert(1)>")
        )
      )
    ).toEqual(nested(node(iframe(LOOM)), { type: "paragraph" }));
  });

  it("is stable when a stored document is saved again", () => {
    const once = sanitizeVideoEmbeds(node(iframe(YOUTUBE)));
    expect(sanitizeVideoEmbeds(once)).toEqual(once);
  });

  it.each([null, undefined, "text", 1, {}, { type: "doc", content: "bad" }])(
    "passes through what holds no nodes: %j",
    (value) => {
      expect(sanitizeVideoEmbeds(value)).toEqual(value);
    }
  );

  it("survives malformed nodes", () => {
    expect(
      sanitizeVideoEmbeds({
        type: "doc",
        content: [null, "x", { type: "htmlContent", attrs: null }]
      })
    ).toEqual({ type: "doc", content: [null, "x", { type: "paragraph" }] });
  });
});

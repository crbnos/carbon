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

  it.each<unknown>([
    ...[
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
    ].map(iframe),
    undefined,
    null,
    1,
    true,
    {},
    [iframe(LOOM)],
    ""
  ])("refuses %j", (html) => {
    expect(parseVideoEmbed(html)).toBeNull();
  });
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
    const clean = sanitizeVideoEmbeds(
      nested(
        {
          ...node(`<img src=x onerror=alert(1)>${iframe(LOOM)}`, "<svg>"),
          content: [node("<script>")]
        },
        node("<img src=x onerror=alert(1)>"),
        { type: "htmlContent", attrs: null }
      )
    );
    expect(clean).toEqual(
      nested(node(iframe(LOOM)), { type: "paragraph" }, { type: "paragraph" })
    );
    // Saving it again changes nothing.
    expect(sanitizeVideoEmbeds(clean)).toEqual(clean);
  });

  it.each([
    null,
    undefined,
    "text",
    1,
    {},
    { type: "doc", content: "bad" },
    { type: "doc", content: [null, "x"] }
  ])("passes through what holds no nodes: %j", (value) => {
    expect(sanitizeVideoEmbeds(value)).toEqual(value);
  });
});

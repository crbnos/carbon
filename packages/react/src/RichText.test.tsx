// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { VIDEO_EMBED_SANDBOX } from "@carbon/utils/video-embed";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RichText } from "./RichText";

const paragraph = (...content: object[]) => ({
  type: "doc",
  content: [{ type: "paragraph", content }]
});

const render = (doc: object, props = {}) =>
  renderToStaticMarkup(<RichText content={doc as never} {...props} />);

describe("RichText", () => {
  it("renders marks as elements", () => {
    const html = render(
      paragraph({
        type: "text",
        text: "Torque",
        marks: [{ type: "bold" }, { type: "italic" }]
      })
    );
    expect(html).toBe("<div><p><strong><em>Torque</em></strong></p></div>");
  });

  it("renders mentions through renderMention", () => {
    const html = render(
      paragraph({ type: "mention", attrs: { id: "item_1", label: "Spacer" } }),
      {
        renderMention: ({ id, label }: { id: string; label: string }) => (
          <button type="button" data-item={id}>
            {label}
          </button>
        )
      }
    );
    expect(html).toContain('<button type="button" data-item="item_1">Spacer');
  });

  it("drops links with unsafe protocols", () => {
    const html = render(
      paragraph({
        type: "text",
        text: "click",
        marks: [{ type: "link", attrs: { href: "javascript:alert(1)" } }]
      })
    );
    expect(html).toBe("<div><p>click</p></div>");
  });

  it("embeds only known video players, never the stored markup", () => {
    const embed = (html: string) =>
      render({
        type: "doc",
        content: [{ type: "htmlContent", attrs: { html, type: "loom" } }]
      });
    expect(
      embed('<iframe src="https://www.loom.com/embed/abc123"></iframe>')
    ).toContain(
      'src="https://www.loom.com/embed/abc123" title="loom" sandbox='
    );
    expect(embed('<img src=x onerror="alert(1)">')).toBe("<div></div>");
    expect(
      embed('<iframe src="https://evil.test/embed/abc123"></iframe>')
    ).toBe("<div></div>");
    expect(
      embed('<iframe src="https://www.youtube.com/embed/a_b-1"></iframe>')
    ).toContain(
      `src="https://www.youtube.com/embed/a_b-1" title="youtube" sandbox="${VIDEO_EMBED_SANDBOX}"`
    );
  });

  it("names a task's checkbox by the task's text", () => {
    const html = render({
      type: "doc",
      content: [
        {
          type: "taskList",
          content: [
            {
              type: "taskItem",
              attrs: { checked: true },
              content: [
                {
                  type: "paragraph",
                  content: [{ type: "text", text: "Deburr" }]
                }
              ]
            }
          ]
        }
      ]
    });
    // The checkbox points at the id the task's text carries.
    expect(html).toMatch(
      /aria-labelledby="([^"]+)"[^>]*\/><div id="\1"><p>Deburr<\/p><\/div>/
    );
  });

  it("reads a legacy string scalar as text", () => {
    expect(render("Net 30" as never)).toBe("<div><p>Net 30</p></div>");
  });
});

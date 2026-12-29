// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment jsdom

import { VIDEO_EMBED_SANDBOX } from "@carbon/utils/video-embed";
import { Editor } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateHTML } from "../HTML";
import { defaultExtensions } from "./extensions";

const LOOM = "https://www.loom.com/embed/abc123";
const YOUTUBE = "https://www.youtube.com/embed/a_b-C9";
const XSS = '<img src="x" onerror="alert(1)"><script>alert(1)</script>';
// What the paste handler has always stored.
const stored = (src: string) =>
  `<div><div style="position: relative; padding-bottom: 62.5%; height: 0;"><iframe src="${src}" frameborder="0" webkitallowfullscreen mozallowfullscreen allowfullscreen style="position: absolute; top: 0; left: 0; width: 100%; height: 100%;"></iframe></div></div>`;

const docWith = (attrs: Record<string, unknown>) => ({
  type: "doc",
  content: [
    { type: "paragraph", content: [{ type: "text", text: "before" }] },
    { type: "htmlContent", attrs }
  ]
});

// Every string handed to the HTML parser through `innerHTML`.
let parsed: string[] = [];
let editor: Editor | undefined;

beforeEach(() => {
  parsed = [];
  const { set } = Object.getOwnPropertyDescriptor(
    Element.prototype,
    "innerHTML"
  )!;
  vi.spyOn(Element.prototype, "innerHTML", "set").mockImplementation(function (
    this: Element,
    html: string
  ) {
    parsed.push(html);
    set!.call(this, html);
  });
});

afterEach(() => {
  editor?.destroy();
  editor = undefined;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function mount(attrs: Record<string, unknown>) {
  const element = document.createElement("div");
  document.body.appendChild(element);
  editor = new Editor({
    element,
    extensions: defaultExtensions,
    content: docWith(attrs)
  });
  const box = element.querySelector("[data-video-embed]")!;
  expect(element.textContent).toContain("before");
  return box;
}

const names = (element: Element) => element.getAttributeNames().sort();

describe("htmlContent in a mounted editor", () => {
  it("renders none of an untrusted node's markup or attributes", () => {
    const box = mount({ html: XSS, type: '"><img src=x onerror=alert(1)>' });
    expect(box.childNodes).toHaveLength(0);
    expect(box.getAttribute("data-video-embed")).toBe("");
    expect(names(box)).toEqual(
      expect.not.arrayContaining(["onerror", "onclick", "style"])
    );
    expect(parsed.join()).not.toContain("alert");
  });

  it.each([
    ["loom", LOOM],
    ["youtube", YOUTUBE]
  ])("plays a stored %s embed in a sandbox", (type, src) => {
    const box = mount({ html: stored(src), type });
    const iframe = box.querySelector("iframe")!;
    expect(box.getAttribute("data-video-embed")).toBe(type);
    expect(iframe.getAttribute("src")).toBe(src);
    expect(iframe.getAttribute("sandbox")).toBe(VIDEO_EMBED_SANDBOX);
    expect(iframe.hasAttribute("allowfullscreen")).toBe(true);
  });

  it("takes only the player from markup that mixes the two", () => {
    const box = mount({
      html: `${XSS}<iframe src="https://evil.test/"></iframe><iframe onload="alert(1)" srcdoc="<script>alert(1)</script>" src="${LOOM}"></iframe>`,
      type: "youtube"
    });
    const elements = [...box.querySelectorAll("*")];
    expect(elements.map((e) => e.tagName)).toEqual(["DIV", "IFRAME"]);
    expect(names(elements[1]!)).toEqual([
      "allowfullscreen",
      "class",
      "sandbox",
      "src",
      "title"
    ]);
    expect(elements[1]!.getAttribute("src")).toBe(LOOM);
    expect(elements[1]!.getAttribute("title")).toBe("loom");
  });

  it.each([
    "https://evil.test/embed/abc",
    "https://www.loom.com.evil.test/embed/abc",
    "javascript:alert(1)"
  ])("refuses an iframe from %s", (src) => {
    const box = mount({ html: `<iframe src="${src}"></iframe>` });
    expect(box.childNodes).toHaveLength(0);
  });

  it.each([
    {},
    { html: null },
    { html: 1, type: {} },
    { html: { toString: "x" }, type: null },
    // ProseMirror reads arrays as DOM specs; one must not become an element.
    { html: ["img", { src: "x", onerror: "alert(1)" }], type: ["script"] },
    { html: "", onclick: "alert(1)", style: "position:fixed" }
  ])("ignores malformed attributes: %j", (attrs) => {
    const box = mount(attrs);
    expect(box.childNodes).toHaveLength(0);
    expect(names(box)).toEqual(
      expect.not.arrayContaining(["onclick", "onerror", "style"])
    );
  });
});

describe("htmlContent in generateHTML", () => {
  it("never parses the stored markup, before DOMPurify or in it", () => {
    const parse = vi.spyOn(DOMParser.prototype, "parseFromString");
    const html = generateHTML(docWith({ html: XSS + stored(LOOM), type: XSS }));
    expect(html).toContain("<p>before</p>");
    expect(html).not.toContain("alert");
    const all = [...parsed, ...parse.mock.calls.map(([source]) => source)];
    // DOMPurify parsed what Tiptap built, so the spies saw the real path.
    expect(all.some((source) => source.includes(LOOM))).toBe(true);
    expect(all.join()).not.toMatch(/alert|onerror|<script/);
  });
});

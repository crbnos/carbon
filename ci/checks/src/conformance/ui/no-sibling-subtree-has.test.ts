// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { noSiblingSubtreeHas, stylesheets } from "./no-sibling-subtree-has";

const css = (contents: string) =>
  noSiblingSubtreeHas.scan("theme.css", contents).map((v) => v.line);
const tsx = (contents: string) =>
  noSiblingSubtreeHas.scan("Modal.tsx", contents).map((v) => v.line);

describe("no-sibling-subtree-has", () => {
  it("no-sibling-subtree-has flags the stacked-backdrop rule that froze Safari", () => {
    expect(
      css(`body:not([data-sheet-open])
  > [data-backdrop]:has(
    ~ [data-backdrop][data-state="open"],
    ~ * [data-backdrop][data-state="open"]
  ) {
  background-color: transparent;
}`)
    ).toEqual([2]);
  });

  it("flags a sibling then a child step, and a next sibling then a descendant", () => {
    expect(css(".a:has(~ .b > .c) {}\n.d:has(+ div .e) {}")).toEqual([1, 2]);
  });

  it("flags the same shape in a Tailwind class, where _ is a space", () => {
    expect(
      tsx(`className="[&:has(~_*_[data-backdrop])]:bg-transparent"`)
    ).toEqual([1]);
    expect(tsx(`className="has-[+_div_.e]:hidden"`)).toEqual([1]);
  });

  it("passes a comment that names the pattern it warns against", () => {
    expect(
      css(`/*
 * Never match a later sibling's subtree (\`:has(~ * …)\`): Safari re-checks.
 */
body > [data-backdrop]:has(~ :is([data-backdrop], [data-backdrop-layer])[data-state="open"]) {}`)
    ).toEqual([]);
  });

  it("passes steps that stay among siblings or go down from the element", () => {
    expect(
      css(
        [
          '.a:has(~ [data-backdrop][data-state="open"]) {}',
          ".a:has(+ .b ~ .c) {}",
          ".a:has(> [data-p1] [data-thumbnail]) {}",
          '.a:has(~ [data-label="a b"]) {}',
          ".a:has(~ .foo_bar) {}"
        ].join("\n")
      )
    ).toEqual([]);
    expect(
      tsx(
        `"max-md:[&:has(~[data-number-stepper])]:pr-[92px] [&:has(+[data-clear-backdrop])]:bg-transparent [&:has(>[data-p1]_[data-thumbnail])]:items-center"`
      )
    ).toEqual([]);
  });

  it("skips a tracked stylesheet deleted from the working tree", () => {
    const root = mkdtempSync(join(tmpdir(), "no-sibling-subtree-has-"));
    try {
      writeFileSync(join(root, "kept.css"), "a {}");
      writeFileSync(join(root, "gone.css"), "a:has(~ * b) {}");
      execFileSync("git", ["init", "-q"], { cwd: root });
      execFileSync("git", ["add", "-A"], { cwd: root });
      unlinkSync(join(root, "gone.css"));
      expect(stylesheets(root).map(({ file }) => file)).toEqual(["kept.css"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

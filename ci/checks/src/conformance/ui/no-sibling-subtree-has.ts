// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { defineCheck, type SourceFile, type Violation } from "../../check";
import { lineOf } from "../../sources/text";
import { loadTypescriptFiles } from "../../sources/typescript";

// A `:has()` that steps to a sibling and then down into it, such as
// `:has(~ * [data-backdrop])`, asks about every element inside every later
// sibling. To keep the answer current, WebKit re-checks the whole page each
// time an element is inserted anywhere, so the work grows with the square of
// the page: the MES Schedule board inserts about 17,000 elements and froze
// Safari (and the ERP tab in the same process) for over 10 seconds.
//
// Steps that stay among siblings (`:has(~ a)`, `:has(+ a ~ b)`) or go down
// from the element itself (`:has(> a b)`) are cheap and pass. The fix for a
// flagged selector is to mark the state where CSS can read it directly: the
// code that opens the later element sets an attribute on the earlier one.
//
// It reads tracked `.css` files, and in TypeScript the Tailwind class tokens
// that hold `:has(` (`[&:has(…)]`, `has-[…]`), where `_` stands for a space.
/** Every tracked `.css` file; one deleted from the working tree is skipped. */
export function stylesheets(root: string): SourceFile[] {
  return execFileSync("git", ["ls-files", "*.css"], {
    cwd: root,
    encoding: "utf8"
  })
    .split("\n")
    .filter(
      (file) =>
        file && !file.includes("node_modules") && existsSync(join(root, file))
    )
    .map((file) => ({
      file,
      contents: readFileSync(join(root, file), "utf8")
    }));
}

export const noSiblingSubtreeHas = defineCheck({
  id: "no-sibling-subtree-has",
  description:
    "No :has() that steps to a sibling and then into its subtree (:has(~ * x), :has(+ a b)): WebKit re-checks the whole page on every insertion.",
  provenance: {
    deprecates:
      ":has(~ * [data-backdrop][data-state=open]) and other sibling-then-descendant :has() selectors",
    replacedBy: "an attribute the code sets on the element, selected directly",
    since: "2026-12-09",
    guards: {
      rule: "packages/config/tailwind/theme.css",
      reason:
        "inserting the MES Schedule board's 17,000 elements kept Safari's main thread busy for over 10 seconds"
    }
  },
  files: (root: string): SourceFile[] => [
    ...stylesheets(root),
    ...loadTypescriptFiles(root).filter(({ contents }) =>
      /:has\(|has-\[/.test(contents)
    )
  ],
  rule() {
    /**
     * `text` with what quotes, brackets and parens hold replaced by `x`, so
     * the spaces inside `[data-label="a b"]` are not read as combinators.
     */
    const blankNested = (text: string): string => {
      let out = "";
      let depth = 0;
      let quote = "";
      for (const ch of text) {
        if (quote) {
          out += "x";
          if (ch === quote) quote = "";
        } else if (ch === '"' || ch === "'") {
          quote = ch;
          out += "x";
        } else if (ch === "[" || ch === "(") {
          depth++;
          out += depth === 1 ? ch : "x";
        } else if (ch === "]" || ch === ")") {
          depth--;
          out += depth === 0 ? ch : "x";
        } else {
          out += depth > 0 ? "x" : ch;
        }
      }
      return out;
    };

    /** The relative selectors of a `:has()` argument, split on top-level commas. */
    const relatives = (arg: string): string[] => {
      const blanked = blankNested(arg);
      const parts: string[] = [];
      let from = 0;
      for (let i = 0; i < blanked.length; i++) {
        if (blanked[i] === ",") {
          parts.push(arg.slice(from, i));
          from = i + 1;
        }
      }
      parts.push(arg.slice(from));
      return parts;
    };

    /** Whether a relative selector steps to a sibling, then into its subtree. */
    const siblingThenSubtree = (relative: string): boolean => {
      const s = blankNested(relative).trim();
      if (!/^[~+]/.test(s)) return false;
      const rest = s
        .slice(1)
        .trim()
        .replace(/\s*([>+~])\s*/g, "$1");
      return /\s|>/.test(rest);
    };

    /** The `:has(` arguments in `text`, each with where its `:has(` starts. */
    const hasArguments = (text: string): { arg: string; at: number }[] => {
      const out: { arg: string; at: number }[] = [];
      for (const match of text.matchAll(/:has\(/g)) {
        const open = (match.index ?? 0) + match[0].length;
        let depth = 1;
        let i = open;
        for (; i < text.length && depth > 0; i++) {
          if (text[i] === "(") depth++;
          else if (text[i] === ")") depth--;
        }
        if (depth === 0)
          out.push({ arg: text.slice(open, i - 1), at: match.index ?? 0 });
      }
      return out;
    };

    const message =
      "This :has() steps to a sibling and then into its subtree, so WebKit re-checks the whole page on every element insertion (a 17,000-element board froze Safari for 10+ s). Have the code set an attribute on this element and select that instead.";

    return (file, contents) => {
      const found: { at: number; snippet: string }[] = [];
      if (file.endsWith(".css")) {
        // A comment may name the pattern it warns against; blank comments
        // out, keeping every offset and line where it was.
        const code = contents.replace(/\/\*[\s\S]*?\*\//g, (comment) =>
          comment.replace(/[^\n]/g, " ")
        );
        for (const { arg, at } of hasArguments(code)) {
          if (relatives(arg).some(siblingThenSubtree)) {
            found.push({
              at,
              snippet: `:has(${arg.replace(/\s+/g, " ").trim()})`
            });
          }
        }
      } else {
        // Tailwind class tokens: no whitespace, `_` is a space.
        for (const token of contents.matchAll(
          /[^\s"'`]*(?::has\(|has-\[)[^\s"'`]*/g
        )) {
          const text = token[0];
          const args = [
            ...hasArguments(text).map(({ arg }) => arg),
            ...[...text.matchAll(/has-\[([^\]]*(?:\[[^\]]*\][^\]]*)*)\]/g)].map(
              (m) => m[1] ?? ""
            )
          ].map((arg) => arg.replace(/(?<!\\)_/g, " "));
          if (args.some((arg) => relatives(arg).some(siblingThenSubtree))) {
            found.push({ at: token.index ?? 0, snippet: text });
          }
        }
      }
      return found.map(({ at, snippet }): Violation => ({
        file,
        line: lineOf(contents, at),
        snippet,
        message
      }));
    };
  }
});

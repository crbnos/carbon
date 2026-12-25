// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Node, Rule } from "../syntax.ts";

const banned = [
  {
    pattern: /(?:^|[\s:])ease-in(?=$|\s)/,
    message:
      "ease-in starts slowly, so the UI feels late: use ease-out, or a named easing token"
  },
  {
    pattern: /(?:^|[\s:])ease-\[cubic-bezier\(/,
    message: "Use a named easing token, not a curve typed by hand"
  },
  {
    pattern: /(?:^|[\s:])text-wrap-(?:balance|pretty)(?=$|\s)/,
    message:
      "Not a Tailwind class: use text-balance on a heading and text-pretty on body text"
  }
];

/** Tailwind classes the UI does not use. See `.claude/rules/conventions-ui.md`. */
export const bannedClasses: Rule = {
  create(context) {
    if (!/ease-(?:in|\[)|text-wrap-/.test(context.sourceCode.text)) return {};
    const check = (node: Node, text: string) => {
      for (const { pattern, message } of banned)
        if (pattern.test(text)) context.report({ node, message });
    };
    return {
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.raw);
      }
    };
  }
};

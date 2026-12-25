// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { calleeName, type Node, type Rule } from "../syntax.ts";

const tagged = (node: Node | undefined, tag: string) =>
  node?.type === "TaggedTemplateExpression" &&
  node.tag.type === "Identifier" &&
  node.tag.name === tag;

/**
 * Translate with `useLingui().t` or `<Trans>`. `i18n._(msg`Scrap`)` is the long
 * way round to `` t`Scrap` ``; rendering a descriptor built elsewhere,
 * `i18n._(descriptor)`, is fine. ICU reads an apostrophe before a brace as a
 * quote, so `'{name}'` shows the placeholder's own name; a quoted literal
 * brace, `'{'`, is fine. The global `t` is a restricted import in the config.
 * See `.claude/rules/i18n-lingui-system.md`.
 */
export const linguiMacroMisuse: Rule = {
  create(context) {
    const quoted = (node: Node) =>
      context.report({
        node,
        message:
          "An apostrophe before a placeholder quotes it in ICU, so it shows as {name}; drop the apostrophes"
      });
    return {
      CallExpression(node) {
        const [message] = node.arguments;
        const name = calleeName(node);
        const unwraps =
          (name === "_" && tagged(message, "msg")) ||
          (name === "t" &&
            message?.type === "CallExpression" &&
            calleeName(message) === "msg");
        if (!unwraps) return;
        context.report({
          node,
          message: "Use t`...` instead of unwrapping a literal msg`...`"
        });
      },
      TaggedTemplateExpression(node) {
        if (!tagged(node, "t")) return;
        // The last quasi has no placeholder after it.
        for (const quasi of node.quasi.quasis.slice(0, -1))
          if (quasi.value.raw.endsWith("'")) quoted(quasi);
      },
      JSXText(node) {
        const { parent } = node;
        if (
          !node.value.endsWith("'") ||
          parent.type !== "JSXElement" ||
          parent.openingElement.name.type !== "JSXIdentifier" ||
          parent.openingElement.name.name !== "Trans"
        )
          return;
        const next = parent.children[parent.children.indexOf(node) + 1];
        if (
          next?.type === "JSXExpressionContainer" &&
          next.expression.type !== "Literal"
        )
          quoted(node);
      }
    };
  }
};

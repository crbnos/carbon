// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Node, Rule } from "../syntax.ts";

const isNothing = (node: Node) =>
  (node.type === "BlockStatement" && node.body.length === 0) ||
  (node.type === "Identifier" && node.name === "undefined") ||
  (node.type === "Literal" && node.value === null) ||
  (node.type === "UnaryExpression" && node.operator === "void");

/**
 * Modal and Drawer hide their close button when they are held open with no
 * `onOpenChange`. A handler that does nothing defeats that: the dialog still
 * cannot be closed, and the X is back, clickable and dead.
 */
export const noNoopOpenChange: Rule = {
  create(context) {
    return {
      JSXAttribute(node) {
        if (
          node.name.name !== "onOpenChange" ||
          node.value?.type !== "JSXExpressionContainer"
        )
          return;
        const handler = node.value.expression;
        const noop =
          handler.type === "ArrowFunctionExpression"
            ? isNothing(handler.body)
            : handler.type === "Identifier" && handler.name === "noop";
        if (!noop) return;
        context.report({
          node,
          message:
            "Remove onOpenChange: a dialog with no handler cannot be dismissed and shows no close button"
        });
      }
    };
  }
};

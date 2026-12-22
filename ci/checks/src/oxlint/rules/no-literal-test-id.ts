// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { calleeName, type Rule } from "../syntax.ts";

/**
 * Test ids live in one list, `TestRegistry` in packages/testing/src/registry.ts,
 * that the app and the end-to-end tests both import. An id typed as a string
 * at the element is not in that list: no test can name it without retyping it,
 * and renaming it breaks a test at run time, not at typecheck. `testId`, the
 * id a shared component was given, passes.
 */
export const noLiteralTestId: Rule = {
  create(context) {
    return {
      JSXAttribute(node) {
        if (node.name.name !== "data-testid") return;
        const id =
          node.value?.type === "JSXExpressionContainer"
            ? node.value.expression
            : undefined;
        if (id?.type === "Identifier" && id.name === "testId") return;
        if (id?.type === "CallExpression" && calleeName(id) === "getTestId")
          return;
        context.report({
          node,
          message:
            'Add the name to `TestRegistry` in packages/testing/src/registry.ts and pass `data-testid={getTestId("action", "…")}`. See .claude/rules/conventions-ui.md, Test ids.'
        });
      }
    };
  }
};

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { memberName, type Rule } from "../syntax.ts";

/**
 * An operation handles every failure one way, as a Result, so a reader never
 * has to tell a caught throw from a returned refusal. See
 * `.claude/rules/conventions-services.md`.
 */
export const noTryCatchInOperation: Rule = {
  create(context) {
    const message =
      "An operation reads a failure with Result.tryPromise: const saved = await Result.tryPromise({ try: () => …, catch: (error) => error }); if (saved.isErr()) …";
    return {
      TryStatement(node) {
        context.report({ node, message });
      },
      CallExpression(node) {
        if (memberName(node.callee) === "catch")
          context.report({ node, message });
      }
    };
  }
};

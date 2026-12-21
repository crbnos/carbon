// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { memberName, type Rule } from "../syntax.ts";

/**
 * `ctx.transaction` returns a failed write in its Result instead of throwing,
 * so an awaited transaction nobody reads turns a failure into a success. It is
 * the same on any context (`tx`, `system`, `this.ctx`). Kysely's
 * `db.transaction()` takes no argument and is left alone. See
 * `.claude/rules/conventions-services.md`.
 */
export const transactionResultUsed: Rule = {
  create(context) {
    return {
      ExpressionStatement({ expression }) {
        const discards =
          expression.type === "AwaitExpression" ||
          (expression.type === "UnaryExpression" &&
            expression.operator === "void");
        if (!discards) return;
        const call = expression.argument;
        if (
          call.type !== "CallExpression" ||
          call.arguments.length === 0 ||
          memberName(call.callee) !== "transaction"
        )
          return;
        context.report({
          node: expression,
          message:
            "ctx.transaction gives a Result and never throws: a refusal or a failed write is only in it. Read it: const saved = await ctx.transaction(…); if (saved.isErr()) return saved.error;"
        });
      }
    };
  }
};

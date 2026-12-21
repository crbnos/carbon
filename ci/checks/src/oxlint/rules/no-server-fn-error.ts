// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Rule } from "../syntax.ts";

const removed =
  /^(?:ServerFnError|InvalidInputError|toServerFnError|serverFnRefusal|serverFnFailure|fromServerFn)$/;

/**
 * A building block or posting engine refuses with a refusal, never with an
 * error family of its own. A second family meant a failure was translated
 * three ways (the engines, the operations, the gate) that disagreed, and a
 * thrown `NotFoundError` reached the person as "Something went wrong" unless
 * its caller caught it by hand. See `.claude/rules/conventions-services.md`.
 */
export const noServerFnError: Rule = {
  create(context) {
    return {
      Identifier(node) {
        const { name, parent } = node;
        const refusal =
          (name === "NotFoundError" || name === "ForbiddenError") &&
          ((parent.type === "NewExpression" && parent.callee === node) ||
            (parent.type === "ClassDeclaration" && parent.id === node));
        if (!refusal && !removed.test(name)) return;
        // `import { a }` holds the name twice, at one place.
        if (parent.type === "ImportSpecifier" && parent.local !== node) return;
        context.report({
          node,
          message:
            "Refuse with a refusal from @carbon/api/refusal: throw new ValidationRefusal({ message }), NotFoundRefusal, ForbiddenRefusal, RuleRefusal, InternalFailure"
        });
      }
    };
  }
};

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { calleeName, contains, memberName, type Rule } from "../syntax.ts";

const effects = new Set([
  "transform",
  "refine",
  "superRefine",
  "check",
  "overwrite",
  "pipe",
  "preprocess"
]);

/**
 * zod v4 returns a `.default()` value AS IS for an `undefined` input; it no
 * longer parses it through the schema. On a chain with a transform, refinement
 * or pipe, in the schema or in a shape inside it, the default skips the
 * effect: `z.string().min(3).transform(fn).default("ab")` gives "ab". The
 * typecheck cannot see it, because the value fits the OUTPUT type.
 * `.prefault()` parses its value.
 */
export const noDefaultOnEffects: Rule = {
  create(context) {
    return {
      CallExpression(node) {
        if (memberName(node.callee) !== "default") return;
        if (node.callee.type !== "MemberExpression") return;
        const hasEffect = contains(
          context,
          node.callee.object,
          (inner) =>
            inner.type === "CallExpression" &&
            inner.callee.type === "MemberExpression" &&
            effects.has(calleeName(inner) ?? "")
        );
        if (!hasEffect) return;
        context.report({
          node: node.callee.property,
          message:
            "`.default()` after a transform/refine/pipe is NOT re-parsed in zod v4 — the value bypasses the effect. Put `.default()` before the effect (`z.preprocess(fn, schema.default(x))`), or use `.prefault()` to parse it. `.prefault()` does not fill in an undefined the effect returns, such as an empty field's."
        });
      }
    };
  }
};

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Node, Rule } from "../syntax.ts";

const named = (node: Node | null, name: string) =>
  node?.type === "Property" &&
  node.key.type === "Identifier" &&
  node.key.name === name;

/**
 * `limit: 0` in an Inngest `concurrency` block is no capacity, not unlimited:
 * it shipped in two handlers and parked every webhook delivery in QUEUED
 * forever. No unit test reaches the config object of `createFunction`.
 */
export const noZeroConcurrency: Rule = {
  create(context) {
    return {
      Property(node) {
        if (
          !named(node, "limit") ||
          node.value.type !== "Literal" ||
          node.value.value !== 0 ||
          !named(node.parent.parent, "concurrency")
        )
          return;
        context.report({
          node,
          message:
            "concurrency.limit 0 is no capacity, not unlimited — every run parks in QUEUED forever. Use >= 1, or omit the concurrency block."
        });
      }
    };
  }
};

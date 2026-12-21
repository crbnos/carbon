// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Node, type Rule, stringValue } from "../syntax.ts";

/**
 * Realtime runs on private broadcast topics (`@carbon/query`). The
 * `supabase_realtime` publication is empty, so a `postgres_changes`
 * subscription is accepted, delivers nothing and reports no error: the ERP job
 * page sat on two of them and never showed an operation finished on the shop
 * floor. A table with no broadcast handler does not compile, so this string is
 * the only way left to write a subscription that stays silent. See
 * `.claude/rules/realtime-system.md`.
 */
export const noPostgresChanges: Rule = {
  create(context) {
    if (!context.sourceCode.text.includes("postgres_changes")) return {};
    const check = (node: Node) => {
      if (stringValue(node) !== "postgres_changes") return;
      context.report({
        node,
        message:
          "Declare the table in the route's `handle.realtime`, or use `useRealtime` / `useChangedRows` from @carbon/query. A table needs a broadcast handler in packages/database/src/event-system/attachments.ts."
      });
    };
    return { Literal: check, TemplateLiteral: check };
  }
};

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { calleeName, type Node, type Rule } from "../syntax.ts";

const getters = new Set([
  "getProcessPool",
  "getPostgresConnectionPool",
  "getPostgresClient",
  "getDatabaseClient",
  "getJobDatabaseClient"
]);

/**
 * The functions of a `*.service.ts` are building blocks that take the handle
 * they run on as a `db: Kysely<KyselyDatabase>` argument: `ctx.asSystem.pg`, or
 * the `tx` of an open `ctx.transaction`. A client built inside the service
 * writes outside the caller's transaction, so a refusal that should roll the
 * write back cannot. Importing `Kysely` types or `sql` is fine. A
 * `.server.ts` file or a route may call `getDatabaseClient()`.
 */
export const noDbClientInService: Rule = {
  create(context) {
    const report = (node: Node) =>
      context.report({
        node,
        message:
          "A *.service.ts must not construct or fetch a DB pool/Kysely client (getDatabaseClient() included) — take a `db: Kysely<KyselyDatabase>` argument and let the service function pass ctx.asSystem.pg (or its transaction), so the write joins the caller's transaction."
      });
    return {
      CallExpression(node) {
        if (getters.has(calleeName(node) ?? "")) report(node.callee);
      },
      NewExpression(node) {
        if (calleeName(node) === "Pool") report(node.callee);
      },
      Identifier(node) {
        if (node.name === "PostgresDriver") report(node);
      }
    };
  }
};

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { calleeName, memberName, type NodeOf, type Rule } from "../syntax.ts";

const postings = /^(?:invokePosting|invokePostingOrThrow|invokeCreate)$/;
const kyselyWrites = /^(?:insertInto|updateTable|deleteFrom)$/;
const clientWrites = /^(?:insert|upsert|update|delete)$/;

function isWrite(node: NodeOf<"CallExpression">): boolean {
  const { callee } = node;
  const name = calleeName(node) ?? "";
  if (callee.type !== "MemberExpression") return postings.test(name);
  if (kyselyWrites.test(name)) return true;
  // `<client>.from(<table>).insert(…)`
  const { object } = callee;
  return (
    clientWrites.test(name) &&
    object.type === "CallExpression" &&
    object.arguments.length === 1 &&
    memberName(object.callee) === "from"
  );
}

/**
 * An ERP route writes only through a service function. A write in a route is
 * logic the API and MCP cannot reach: a tool named like the button does less
 * than the button. Only calls that are certainly writes match; `.rpc()` reads
 * as often as it writes, and a write building block called from a
 * `.service.ts` is not seen.
 *
 * The auth routes (OAuth, invite, unlock, passkeys) write sign-in records,
 * which are no operation of a company. Each such write says so in an
 * `oxlint-disable-next-line` comment.
 */
export const routeActionShape: Rule = {
  create(context) {
    return {
      CallExpression(node) {
        if (!isWrite(node)) return;
        context.report({
          node: node.callee,
          message:
            "Move this write into a service function (defineServiceFn in the module's .server.ts) and call it from the route."
        });
      }
    };
  }
};

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { memberName, type Node, type Rule, stringValue } from "../syntax.ts";

const columns = /\b(?:isSandbox|sandboxRecipients)\b/;

/** Code that runs only on the server, where an exit could act on the flag. */
const serverFile =
  /\.(?:server|service)\.tsx?$|\/packages\/(?:api|database|ee|jobs|lib|stripe)\/src\//;

/**
 * A sandbox company may reach only its own people. Email, Stripe, accounting
 * connects and workflow webhooks all ask `getCompanySandbox`, so the rule has
 * one source. A hand-written select of the columns, or a field of a row read
 * with `*`, is where a later exit would read the flag its own way, and miss the
 * allowlist or the fail-closed read. The helper names its flag `enabled`, so in
 * server code any `.isSandbox` is a raw column read. Browser code shows the
 * flag from the app shell, so there only a select is reported.
 */
export const sandboxReadThroughHelper: Rule = {
  create(context) {
    const report = (node: Node) =>
      context.report({
        node,
        message:
          "Read the sandbox rule with getCompanySandbox (@carbon/database/sandbox)"
      });
    const onServer = serverFile.test(context.filename);
    return {
      CallExpression(node) {
        if (memberName(node.callee) !== "select") return;
        const [selected] = node.arguments;
        const items =
          selected?.type === "ArrayExpression" ? selected.elements : [selected];
        for (const item of items)
          if (item && columns.test(stringValue(item) ?? "")) report(item);
      },
      MemberExpression(node) {
        if (onServer && columns.test(memberName(node) ?? "")) report(node);
      }
    };
  }
};

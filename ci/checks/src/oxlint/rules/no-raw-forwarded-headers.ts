// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { memberName, type Node, type Rule, stringValue } from "../syntax.ts";

const forwarded = /^(?:x-forwarded-(?:for|host|proto)|x-real-ip)$/i;

/**
 * The client IP, protocol, host and origin come from the proxy in front of the
 * app, and each proxy we run behind writes those headers differently: the ALB
 * APPENDS to a caller's X-Forwarded-For, so its first entry is forgeable.
 * Reading them by hand is how login rate limits and ITAR audit records ended
 * up keyed on an address the caller chose.
 */
export const noRawForwardedHeaders: Rule = {
  create(context) {
    if (!/x-forwarded-|x-real-ip/i.test(context.sourceCode.text)) return {};
    const check = (node: Node, header: Node | undefined) => {
      if (!forwarded.test(stringValue(header) ?? "")) return;
      context.report({
        node,
        message:
          "Use getClientIp / getRequestProtocol / getRequestHost / getRequestOrigin from @carbon/utils/headers"
      });
    };
    return {
      CallExpression(node) {
        const method = memberName(node.callee);
        if (method === "get" || method === "has")
          check(node, node.arguments[0]);
      },
      MemberExpression(node) {
        if (node.computed) check(node, node.property);
      }
    };
  }
};

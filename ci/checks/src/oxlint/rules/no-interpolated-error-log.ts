// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { memberName, type Rule } from "../syntax.ts";

/**
 * An error log's message is exported as a span attribute and is what errors
 * are grouped by. A value interpolated into it (`Failed to upload
 * ${file.name}`) makes every occurrence a different error and puts the value
 * in the trace.
 */
export const noInterpolatedErrorLog: Rule = {
  create(context) {
    return {
      CallExpression(node) {
        const level = memberName(node.callee);
        if (level !== "error" && level !== "fatal") return;
        if (node.callee.type !== "MemberExpression") return;
        const { object } = node.callee;
        const logger =
          object.type === "Identifier" ? object.name : memberName(object);
        const [message] = node.arguments;
        if (
          !/[lL]og(?:ger)?$/.test(logger ?? "") ||
          message?.type !== "TemplateLiteral" ||
          message.expressions.length === 0
        )
          return;
        context.report({
          node: message,
          message:
            'Use a {placeholder} in the message and pass the value as a property: logger.error("Failed to upload {fileName}", { fileName })'
        });
      }
    };
  }
};

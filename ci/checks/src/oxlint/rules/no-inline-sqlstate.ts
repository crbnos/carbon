// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Node, type Rule, stringValue } from "../syntax.ts";

// The SQLSTATE classes the app meets, and PostgREST's own codes.
const code =
  /^(?:(?:08|2[2-5]|40|42|5[3-8]|P0|XX|F0|HV)[0-9A-Z]{3}|PGRST\d{3})$/;

/** A database failure is read by its kind, never by its SQLSTATE or PostgREST code. */
export const noInlineSqlstate: Rule = {
  create(context) {
    const check = (node: Node) => {
      if (!code.test(stringValue(node) ?? "")) return;
      context.report({
        node,
        message:
          'Read the failure\'s kind: classify(error)?.kind === "duplicate" (@carbon/database/database-error). Every code is classified in that one file, so no caller drifts on what a code means.'
      });
    };
    return { Literal: check, TemplateLiteral: check };
  }
};

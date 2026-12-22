// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { memberName, type Rule } from "../syntax.ts";

/**
 * Text interpolated into a PostgREST `.or()` filter is parsed as filter
 * syntax: a search for "a,b" ended the filter at the comma and the request
 * failed with PGRST100. `searchFilter` quotes the term.
 */
export const noRawOrSearch: Rule = {
  create(context) {
    return {
      CallExpression(node) {
        const [filter] = node.arguments;
        if (memberName(node.callee) !== "or") return;
        if (filter?.type !== "TemplateLiteral") return;
        // The last quasi has no value after it.
        const search = filter.quasis
          .slice(0, -1)
          .some(({ value }) => /\.ilike\.%?$/.test(value.raw));
        if (!search) return;
        context.report({
          node: filter,
          message:
            'Use `.or(searchFilter([...columns], term))` from "@carbon/utils/supabase": interpolated text is parsed as filter syntax, so a comma breaks the request'
        });
      }
    };
  }
};

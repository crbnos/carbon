// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { memberName, type Rule } from "../syntax.ts";

/**
 * A field can save more than once while it is typed in: a date typed slowly
 * is saved with the year it had, then with the new one. A browser test that
 * waits for the first response goes on before the last save, and passes only
 * on a fast computer. `ui.idle()` waits until the page says nothing is saving.
 * A part that saves late, or without the router, sets `aria-busy` from the
 * edit until the save ends.
 */
export const noWaitForResponse: Rule = {
  create(context) {
    return {
      CallExpression(node) {
        if (memberName(node.callee) !== "waitForResponse") return;
        context.report({
          node,
          message:
            "Wait for a save with `ui.idle()` (or `ui.press(name, { saves: true })`): the first response may not be the last save. If the app is not busy while it saves, give the part `aria-busy` from the edit until the save ends"
        });
      }
    };
  }
};

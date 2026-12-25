// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { calleeName, type Rule } from "../syntax.ts";

/**
 * dnd-kit's `useSensor(sensor, options)` memoizes on the options object. An
 * inline literal is a new object on every render, so the sensor is new, and
 * with it the listeners of every draggable under the context: a memoized card
 * then re-renders on each render of its board. On the schedule board that was
 * every card's full body each time the drop target changed, and a drag
 * stuttered (frames over 100 ms with 82 cards).
 */
export const noInlineSensorOptions: Rule = {
  create(context) {
    return {
      CallExpression(node) {
        const [, options] = node.arguments;
        if (calleeName(node) !== "useSensor") return;
        if (options?.type !== "ObjectExpression") return;
        context.report({
          node,
          message:
            "Hoist the options to a module constant: an inline object makes a new sensor, and new listeners for every draggable, on every render"
        });
      }
    };
  }
};

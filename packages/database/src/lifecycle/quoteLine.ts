// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type QuoteLineStatus = Database["public"]["Enums"]["quoteLineStatus"];

/**
 * A quote line's progress, set from the line and marked Complete when its quote is finalized.
 */
export const quoteLineStatus = /* @__PURE__ */ defineMachine<QuoteLineStatus>({
  table: "quoteLine",
  column: "status",
  noun: "quote line",
  states: ["Not Started", "In Progress", "Complete", "No Quote"],
  initial: ["Not Started"],
  moves: {
    "Not Started": ["In Progress", "Complete", "No Quote"],
    "In Progress": ["Not Started", "Complete", "No Quote"],
    Complete: ["Not Started", "In Progress", "No Quote"],
    "No Quote": ["Not Started", "In Progress", "Complete"]
  }
});

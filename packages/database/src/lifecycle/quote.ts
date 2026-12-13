// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type QuoteStatus = Database["public"]["Enums"]["quoteStatus"];

/**
 * A quote's progress: finalized (Sent), won into an order, lost, expired by the daily cleanup, or reopened to Draft.
 */
export const quoteStatus = /* @__PURE__ */ defineMachine<
  QuoteStatus,
  "locked" | "nonAdvancing"
>({
  table: "quote",
  column: "status",
  noun: "quote",
  states: [
    "Draft",
    "Sent",
    "Ordered",
    "Partial",
    "Lost",
    "Cancelled",
    "Expired"
  ],
  initial: ["Draft"],
  moves: {
    Draft: ["Sent", "Ordered", "Partial", "Lost", "Cancelled", "Expired"],
    Sent: ["Draft", "Ordered", "Partial", "Lost", "Cancelled", "Expired"],
    // Reopen (`QuoteHeader`, through `setQuoteStatus`).
    Ordered: ["Draft"],
    Partial: ["Draft", "Sent", "Ordered", "Lost", "Cancelled", "Expired"],
    // Reopen (`QuoteHeader`, through `setQuoteStatus`).
    Lost: ["Draft"],
    // Reopen (`QuoteHeader`, through `setQuoteStatus`).
    Cancelled: ["Draft"],
    // Reopen (`QuoteHeader`, through `setQuoteStatus`).
    Expired: ["Draft"]
  },
  sets: {
    locked: ["Sent", "Ordered", "Partial", "Lost", "Cancelled", "Expired"],
    nonAdvancing: ["Draft", "Lost", "Cancelled", "Expired"]
  }
});

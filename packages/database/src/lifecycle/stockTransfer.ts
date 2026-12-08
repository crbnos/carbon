// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type StockTransferStatus = Database["public"]["Enums"]["stockTransferStatus"];

/**
 * A stock transfer's picking: released on create, In Progress and Completed as its lines are picked, and Draft again on Reopen.
 */
export const stockTransferStatus = /* @__PURE__ */ defineMachine<
  StockTransferStatus,
  "locked"
>({
  table: "stockTransfer",
  column: "status",
  noun: "stock transfer",
  states: ["Draft", "Released", "In Progress", "Completed"],
  initial: ["Draft", "Released"],
  moves: {
    Draft: ["Released", "In Progress", "Completed"],
    Released: ["Draft", "In Progress", "Completed"],
    "In Progress": ["Draft", "Released", "Completed"],
    // Reopen (`StockTransferHeader`, through `updateStockTransferStatus`) to Draft; an unpick (`lockStockTransferForPick`) to Released or In Progress.
    Completed: ["Draft", "Released", "In Progress"]
  },
  sets: {
    locked: ["Released", "In Progress", "Completed"]
  }
});

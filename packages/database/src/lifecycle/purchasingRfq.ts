// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type PurchasingRfqStatus = Database["public"]["Enums"]["purchasingRfqStatus"];

/**
 * A purchasing RFQ: requested from suppliers, closed (by hand or the daily cleanup), or reopened.
 */
export const purchasingRfqStatus = /* @__PURE__ */ defineMachine<
  PurchasingRfqStatus,
  "editable" | "locked"
>({
  table: "purchasingRfq",
  column: "status",
  noun: "purchasing RFQ",
  states: ["Draft", "Requested", "Closed"],
  initial: ["Draft"],
  moves: {
    Draft: ["Requested", "Closed"],
    Requested: ["Draft", "Closed"],
    // Reopen (`PurchasingRFQHeader`, through `updatePurchasingRFQStatus`).
    Closed: ["Draft"]
  },
  sets: {
    editable: ["Draft"],
    locked: ["Requested", "Closed"]
  }
});

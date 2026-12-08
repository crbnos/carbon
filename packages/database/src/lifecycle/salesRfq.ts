// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type SalesRfqStatus = Database["public"]["Enums"]["salesRfqStatus"];

/**
 * A sales RFQ: Ready for Quote, Quoted when converted, Closed, or reopened to Draft.
 */
export const salesRfqStatus = /* @__PURE__ */ defineMachine<
  SalesRfqStatus,
  "locked"
>({
  table: "salesRfq",
  column: "status",
  noun: "sales RFQ",
  states: ["Draft", "Ready for Quote", "Closed", "Quoted"],
  initial: ["Draft"],
  moves: {
    Draft: ["Ready for Quote", "Closed", "Quoted"],
    "Ready for Quote": ["Draft", "Closed", "Quoted"],
    // Reopen (`SalesRFQHeader`, through `updateSalesRFQStatus`).
    Closed: ["Draft"],
    // Reopen (`SalesRFQHeader`, through `updateSalesRFQStatus`).
    Quoted: ["Draft"]
  },
  sets: {
    locked: ["Ready for Quote", "Closed", "Quoted"]
  }
});

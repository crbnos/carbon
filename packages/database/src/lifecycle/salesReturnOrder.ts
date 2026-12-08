// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type SalesReturnOrderStatus =
  Database["public"]["Enums"]["salesReturnOrderStatus"];

/**
 * A sales return order (RMA): confirmed, derived from its lines as units are received and serviced, cancelled, or reopened.
 */
export const salesReturnOrderStatus = /* @__PURE__ */ defineMachine<
  SalesReturnOrderStatus,
  "locked"
>({
  table: "salesReturnOrder",
  column: "status",
  noun: "sales return order",
  states: ["Draft", "To Receive", "In Progress", "Completed", "Cancelled"],
  initial: ["Draft"],
  moves: {
    Draft: ["To Receive", "In Progress", "Completed", "Cancelled"],
    "To Receive": ["Draft", "In Progress", "Completed", "Cancelled"],
    "In Progress": ["To Receive", "Completed", "Cancelled"],
    // `refreshSalesReturnOrderStatus` after a receipt void or `voidServiceJobsForReturn`.
    Completed: ["To Receive", "In Progress"],
    // `reopenSalesReturnOrder`.
    Cancelled: ["Draft"]
  },
  sets: {
    locked: ["Completed", "Cancelled"]
  }
});

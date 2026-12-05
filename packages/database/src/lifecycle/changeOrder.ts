// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type ChangeOrderStatus = Database["public"]["Enums"]["changeOrderStatus"];

/**
 * A change notice's stage (`changeNoticeStatusTransitions`): forward one stage at a time, cancelled, reopened.
 */
export const changeOrderStatus = /* @__PURE__ */ defineMachine<
  ChangeOrderStatus,
  "notifyOnEntry"
>({
  table: "changeOrder",
  column: "status",
  noun: "change notice",
  states: [
    "Draft",
    "Start",
    "Engineering Complete",
    "Implementation",
    "Done",
    "Cancelled"
  ],
  initial: ["Draft"],
  moves: {
    Draft: ["Start", "Cancelled"],
    Start: ["Engineering Complete", "Cancelled"],
    "Engineering Complete": ["Implementation", "Cancelled"],
    Implementation: ["Engineering Complete", "Done", "Cancelled"],
    Done: [],
    // Reopen to Draft.
    Cancelled: ["Draft"]
  },
  sets: {
    notifyOnEntry: ["Start", "Implementation", "Done"]
  }
});

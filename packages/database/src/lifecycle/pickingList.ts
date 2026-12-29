// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type PickingListStatus = Database["public"]["Enums"]["pickingListStatus"];

/**
 * A picking list's progress: picked lines derive In Progress, Partial or Completed, and a closed list is reopened before it changes again.
 */
export const pickingListStatus = /* @__PURE__ */ defineMachine<
  PickingListStatus,
  "locked" | "picked"
>({
  table: "pickingList",
  column: "status",
  noun: "picking list",
  states: ["Draft", "In Progress", "Completed", "Cancelled", "Partial"],
  initial: ["Draft"],
  moves: {
    Draft: ["In Progress", "Completed", "Cancelled", "Partial"],
    "In Progress": ["Draft", "Completed", "Cancelled", "Partial"],
    // Reopen: `setPickingListStatus` lets a closed list back to an open status
    // with the inventory delete permission. A job cancel closes a list whose
    // lines it cancelled (`cancelOpenPickingListsForJob`).
    Completed: ["Draft", "In Progress", "Cancelled"],
    // Reopen, as from Completed.
    Cancelled: ["Draft", "In Progress"],
    // Reopen and a job cancel, as from Completed.
    Partial: ["Draft", "In Progress", "Cancelled"]
  },
  sets: {
    locked: ["Completed", "Cancelled", "Partial"],
    // Lists whose lines hold picked stock: picking has started and the list is not cancelled.
    picked: ["In Progress", "Completed", "Partial"]
  }
});

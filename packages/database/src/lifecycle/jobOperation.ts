// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type JobOperationStatus = Database["public"]["Enums"]["jobOperationStatus"];

/**
 * A job operation's progress: set from the schedule and the shop floor, started and finished by production events, and closed when Done or Canceled.
 */
export const jobOperationStatus = /* @__PURE__ */ defineMachine<
  JobOperationStatus,
  "open" | "closed"
>({
  table: "jobOperation",
  column: "status",
  noun: "job operation",
  states: [
    "Canceled",
    "Done",
    "In Progress",
    "Paused",
    "Ready",
    "Todo",
    "Waiting"
  ],
  initial: ["Ready", "Todo", "Waiting"],
  moves: {
    Canceled: [],
    // A receipt void (`restateOutsideOperations`) to In Progress; `applyScrapReplacement` or a shipment void (`postShipment`) to Ready.
    Done: ["In Progress", "Ready"],
    "In Progress": ["Canceled", "Done", "Paused", "Ready", "Todo", "Waiting"],
    Paused: ["Canceled", "Done", "In Progress", "Ready", "Todo", "Waiting"],
    Ready: ["Canceled", "Done", "In Progress", "Paused", "Todo", "Waiting"],
    Todo: ["Canceled", "Done", "In Progress", "Paused", "Ready", "Waiting"],
    Waiting: ["Canceled", "Done", "In Progress", "Paused", "Ready", "Todo"]
  },
  sets: {
    open: ["In Progress", "Paused", "Ready", "Todo", "Waiting"],
    closed: ["Canceled", "Done"]
  }
});

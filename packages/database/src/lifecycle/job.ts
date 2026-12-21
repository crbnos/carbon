// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type JobStatus = Database["public"]["Enums"]["jobStatus"];

/**
 * A job's progress: planned, released, started by its first event, paused and resumed, completed by receipt or shipment, closed, cancelled or reopened.
 *
 * Overdue and Due Today are deprecated: no code writes them, so they have no incoming move.
 */
export const jobStatus = /* @__PURE__ */ defineMachine<
  JobStatus,
  | "planningEditable"
  | "deletable"
  | "cancellable"
  | "reopenable"
  | "locked"
  | "active"
  | "issuable"
>({
  table: "job",
  column: "status",
  noun: "job",
  states: [
    "Draft",
    "Ready",
    "In Progress",
    "Paused",
    "Completed",
    "Cancelled",
    "Overdue",
    "Due Today",
    "Planned",
    "Closed"
  ],
  initial: ["Draft", "Ready", "Planned"],
  moves: {
    Draft: ["Ready", "In Progress", "Completed", "Cancelled", "Planned"],
    Ready: ["In Progress", "Paused", "Completed", "Cancelled"],
    "In Progress": ["Paused", "Completed", "Cancelled"],
    Paused: ["Ready", "Completed", "Cancelled"],
    // `reopenJob` to In Progress; `closeJob`.
    Completed: ["In Progress", "Closed"],
    // `reopenJob`.
    Cancelled: ["Draft"],
    Overdue: [],
    "Due Today": [],
    Planned: ["Ready", "In Progress", "Completed", "Cancelled"],
    Closed: []
  },
  sets: {
    planningEditable: ["Draft", "Planned"],
    deletable: ["Draft", "Overdue", "Due Today", "Planned"],
    cancellable: ["Draft", "Ready", "In Progress", "Paused", "Planned"],
    reopenable: ["Completed", "Cancelled"],
    locked: ["Completed", "Cancelled", "Closed"],
    active: ["Ready", "In Progress", "Paused"],
    issuable: ["Planned", "Ready", "In Progress", "Paused"]
  }
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type LeaseStatus = Database["public"]["Enums"]["leaseStatus"];

/** A lease: activated, then expired, terminated, purchased or cancelled. */
export const leaseStatus = /* @__PURE__ */ defineMachine<
  LeaseStatus,
  "ended" | "billable"
>({
  table: "lease",
  column: "status",
  noun: "lease",
  states: [
    "Draft",
    "Active",
    "Expired",
    "Terminated",
    "Purchased",
    "Cancelled"
  ],
  initial: ["Draft"],
  moves: {
    Draft: ["Active"],
    Active: ["Expired", "Terminated", "Purchased", "Cancelled"],
    Expired: [],
    Terminated: [],
    Purchased: [],
    Cancelled: []
  },
  sets: {
    ended: ["Expired", "Terminated", "Purchased"],
    billable: ["Active", "Expired", "Terminated", "Purchased"]
  }
});

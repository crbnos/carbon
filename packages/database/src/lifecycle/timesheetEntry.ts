// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type TimesheetEntryStatus = Database["public"]["Enums"]["timesheetEntryStatus"];

/**
 * A timesheet entry: submitted, approved or rejected, posted, and sent back to Draft or to employee review when edited.
 */
export const timesheetEntryStatus = /* @__PURE__ */ defineMachine<
  TimesheetEntryStatus,
  "open"
>({
  table: "timesheetEntry",
  column: "status",
  noun: "timesheet entry",
  states: [
    "Draft",
    "Submitted",
    "Approved",
    "Posted",
    "Rejected",
    "Pending Employee Review"
  ],
  initial: ["Draft", "Submitted", "Pending Employee Review"],
  moves: {
    Draft: ["Submitted", "Pending Employee Review"],
    Submitted: [
      "Draft",
      "Approved",
      "Posted",
      "Rejected",
      "Pending Employee Review"
    ],
    Approved: ["Draft", "Submitted", "Posted", "Pending Employee Review"],
    Posted: [],
    // A rejected reversal posts with its resubmitted replacement (`postTimesheet`).
    Rejected: ["Draft", "Posted", "Pending Employee Review"],
    "Pending Employee Review": ["Draft"]
  },
  sets: {
    open: [
      "Draft",
      "Submitted",
      "Approved",
      "Rejected",
      "Pending Employee Review"
    ]
  }
});

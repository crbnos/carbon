// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type MethodChangeRequestStatus =
  Database["public"]["Enums"]["methodChangeRequestStatus"];

/**
 * A method change request: open for an approver, returned to its author,
 * approved into a method, rejected, or withdrawn by its author.
 */
export const methodChangeRequestStatus = /* @__PURE__ */ defineMachine<
  MethodChangeRequestStatus,
  "waiting" | "authorOwns"
>({
  table: "methodChangeRequest",
  column: "status",
  noun: "change request",
  states: ["Open", "Returned", "Approved", "Rejected", "Withdrawn"],
  initial: ["Open"],
  moves: {
    // `approveMethodChanges` (all rows, or some), `rejectMethodChange`, `withdrawMethodChange`.
    Open: ["Approved", "Returned", "Rejected", "Withdrawn"],
    // `resubmitMethodChange`, `withdrawMethodChange`.
    Returned: ["Open", "Withdrawn"],
    Approved: [],
    Rejected: [],
    Withdrawn: []
  },
  sets: { waiting: ["Open"], authorOwns: ["Open", "Returned"] }
});

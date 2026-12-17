// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type ApprovalStatus = Database["public"]["Enums"]["approvalStatus"];

/** An approval request: approved, rejected or cancelled. */
export const approvalRequestStatus =
  /* @__PURE__ */ defineMachine<ApprovalStatus>({
    table: "approvalRequest",
    column: "status",
    noun: "approval request",
    states: ["Pending", "Approved", "Rejected", "Cancelled"],
    initial: ["Pending"],
    moves: {
      Pending: ["Approved", "Rejected", "Cancelled"],
      Approved: [],
      Rejected: [],
      Cancelled: []
    }
  });

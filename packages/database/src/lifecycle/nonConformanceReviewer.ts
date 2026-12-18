// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type NonConformanceTaskStatus =
  Database["public"]["Enums"]["nonConformanceTaskStatus"];

/**
 * An issue task's status: `setIssueTaskStatus` sets any status, as the task card's status menu offers.
 */
export const nonConformanceReviewerStatus =
  /* @__PURE__ */ defineMachine<NonConformanceTaskStatus>({
    table: "nonConformanceReviewer",
    column: "status",
    noun: "issue review",
    states: ["Pending", "In Progress", "Completed", "Skipped"],
    initial: ["Pending"],
    moves: {
      Pending: ["In Progress", "Completed", "Skipped"],
      "In Progress": ["Pending", "Completed", "Skipped"],
      Completed: ["Pending", "In Progress", "Skipped"],
      Skipped: ["Pending", "In Progress", "Completed"]
    }
  });

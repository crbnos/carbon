// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type NonConformanceStatus = Database["public"]["Enums"]["nonConformanceStatus"];

/** A quality issue: started, closed by `completeIssue`, reopened. */
export const nonConformanceStatus =
  /* @__PURE__ */ defineMachine<NonConformanceStatus>({
    table: "nonConformance",
    column: "status",
    noun: "issue",
    states: ["Registered", "In Progress", "Closed"],
    initial: ["Registered"],
    moves: {
      Registered: ["In Progress", "Closed"],
      "In Progress": ["Registered", "Closed"],
      // Reopen: `setIssueStatus`.
      Closed: ["Registered", "In Progress"]
    }
  });

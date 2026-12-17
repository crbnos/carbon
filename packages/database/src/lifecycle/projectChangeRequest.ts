// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type ProjectChangeRequestStatus =
  Database["public"]["Enums"]["projectChangeRequestStatus"];

/**
 * A project change request: submitted for review, approved or rejected, applied, cancelled, or reopened.
 */
export const projectChangeRequestStatus =
  /* @__PURE__ */ defineMachine<ProjectChangeRequestStatus>({
    table: "projectChangeRequest",
    column: "status",
    noun: "change request",
    states: [
      "Draft",
      "In Review",
      "Approved",
      "Rejected",
      "Applied",
      "Cancelled"
    ],
    initial: ["Draft"],
    moves: {
      Draft: ["In Review", "Cancelled"],
      "In Review": ["Approved", "Rejected", "Cancelled"],
      // `applyChangeRequest`; `reopenChangeRequest` to Draft.
      Approved: ["Draft", "Applied"],
      // `reopenChangeRequest`.
      Rejected: ["Draft"],
      Applied: [],
      Cancelled: []
    }
  });

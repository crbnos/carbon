// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type ChangeOrderTaskStatus =
  Database["public"]["Enums"]["changeOrderTaskStatus"];

/** A change notice task's status, set to any status from the task card. */
export const changeOrderActionTaskStatus =
  /* @__PURE__ */ defineMachine<ChangeOrderTaskStatus>({
    table: "changeOrderActionTask",
    column: "status",
    noun: "change notice task",
    states: ["Pending", "In Progress", "Completed", "Skipped"],
    initial: ["Pending"],
    moves: {
      Pending: ["In Progress", "Completed", "Skipped"],
      "In Progress": ["Pending", "Completed", "Skipped"],
      Completed: ["Pending", "In Progress", "Skipped"],
      Skipped: ["Pending", "In Progress", "Completed"]
    }
  });

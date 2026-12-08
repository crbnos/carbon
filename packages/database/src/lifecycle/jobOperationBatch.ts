// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type JobOperationBatchStatus =
  Database["public"]["Enums"]["jobOperationBatchStatus"];

/**
 * A batch of operations run together: released, unreleased, completed in two steps.
 */
export const jobOperationBatchStatus = /* @__PURE__ */ defineMachine<
  JobOperationBatchStatus,
  "releasable" | "dissolvable" | "released"
>({
  table: "jobOperationBatch",
  column: "status",
  noun: "operation batch",
  states: ["Planned", "Active", "Completing", "Completed"],
  initial: ["Planned", "Active"],
  moves: {
    Planned: ["Active"],
    Active: ["Planned", "Completing"],
    Completing: ["Completed"],
    Completed: []
  },
  sets: {
    releasable: ["Planned"],
    dissolvable: ["Planned", "Active"],
    // On the floor: the batch runs in batch mode.
    released: ["Active", "Completing"]
  }
});

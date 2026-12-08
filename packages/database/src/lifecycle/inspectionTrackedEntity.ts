// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type TrackedEntityStatus = Database["public"]["Enums"]["trackedEntityStatus"];

/**
 * The status a unit had before an inspection held it: written on insert, read back when the hold is cancelled, never moved.
 */
export const inspectionTrackedEntityPreviousStatus =
  /* @__PURE__ */ defineMachine<TrackedEntityStatus>({
    table: "inspectionTrackedEntity",
    column: "previousStatus",
    noun: "inspected unit",
    states: [
      "Available",
      "Reserved",
      "On Hold",
      "Consumed",
      "Rejected",
      "Scrapped"
    ],
    initial: [
      "Available",
      "Reserved",
      "On Hold",
      "Consumed",
      "Rejected",
      "Scrapped"
    ],
    moves: {
      Available: [],
      Reserved: [],
      "On Hold": [],
      Consumed: [],
      Rejected: [],
      Scrapped: []
    }
  });

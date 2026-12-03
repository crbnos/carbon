// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type RevenueScheduleStatus =
  Database["public"]["Enums"]["revenueScheduleStatus"];

/**
 * A revenue recognition row: posted by a recognition run or the accounting enable, back to Planned when the run is reversed.
 */
export const revenueRecognitionScheduleStatus =
  /* @__PURE__ */ defineMachine<RevenueScheduleStatus>({
    table: "revenueRecognitionSchedule",
    column: "status",
    noun: "revenue schedule row",
    states: ["Planned", "Posted"],
    initial: ["Planned", "Posted"],
    moves: {
      Planned: ["Posted"],
      // `reverseRevenueRecognitionRun`.
      Posted: ["Planned"]
    }
  });

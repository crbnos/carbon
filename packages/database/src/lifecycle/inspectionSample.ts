// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type InspectionSampleStatusType =
  Database["public"]["Enums"]["inspectionSampleStatusType"];

/**
 * One sampled unit's verdict, derived from its measurements each time one is recorded.
 */
export const inspectionSampleStatus =
  /* @__PURE__ */ defineMachine<InspectionSampleStatusType>({
    table: "inspectionSample",
    column: "status",
    noun: "inspection sample",
    states: ["Pending", "Passed", "Failed"],
    initial: ["Pending"],
    moves: {
      Pending: ["Passed", "Failed"],
      Passed: ["Pending", "Failed"],
      Failed: ["Pending", "Passed"]
    }
  });

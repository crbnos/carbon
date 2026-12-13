// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type InspectionSampleStatusType =
  Database["public"]["Enums"]["inspectionSampleStatusType"];

/**
 * One feature's measured verdict, computed from the value against its tolerance each time it is recorded.
 */
export const inspectionMeasurementStatus =
  /* @__PURE__ */ defineMachine<InspectionSampleStatusType>({
    table: "inspectionMeasurement",
    column: "status",
    noun: "inspection measurement",
    states: ["Pending", "Passed", "Failed"],
    initial: ["Pending", "Passed", "Failed"],
    moves: {
      Pending: ["Passed", "Failed"],
      Passed: ["Pending", "Failed"],
      Failed: ["Pending", "Passed"]
    }
  });

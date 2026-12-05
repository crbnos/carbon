// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type InspectionStatusType = Database["public"]["Enums"]["inspectionStatusType"];

/**
 * An inspection lot: In Progress once a sample is recorded, closed by its disposition, cancelled by hand or when its receipt is voided.
 */
export const inspectionStatus = /* @__PURE__ */ defineMachine<
  InspectionStatusType,
  "closed"
>({
  table: "inspection",
  column: "status",
  noun: "inspection lot",
  states: [
    "Pending",
    "In Progress",
    "Passed",
    "Failed",
    "Partial",
    "Cancelled"
  ],
  initial: ["Pending"],
  moves: {
    Pending: ["In Progress", "Passed", "Failed", "Partial", "Cancelled"],
    "In Progress": ["Pending", "Passed", "Failed", "Partial", "Cancelled"],
    // `reverseDocumentStock`: voiding the document cancels its lot.
    Passed: ["Cancelled"],
    // `reverseDocumentStock`.
    Failed: ["Cancelled"],
    // `reverseDocumentStock`.
    Partial: ["Cancelled"],
    Cancelled: []
  },
  sets: {
    closed: ["Passed", "Failed", "Partial", "Cancelled"]
  }
});

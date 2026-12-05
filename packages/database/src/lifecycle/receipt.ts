// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type ReceiptStatus = Database["public"]["Enums"]["receiptStatus"];
type ReceiptInspectionStatus =
  Database["public"]["Enums"]["receiptInspectionStatus"];

/**
 * A receipt's posting: the post claims it (Pending), posts it, and a void or a force delete voids it.
 */
export const receiptStatus = /* @__PURE__ */ defineMachine<ReceiptStatus>({
  table: "receipt",
  column: "status",
  noun: "receipt",
  states: ["Draft", "Pending", "Posted", "Voided"],
  initial: ["Draft", "Posted"],
  moves: {
    Draft: ["Pending", "Posted"],
    Pending: ["Draft", "Posted"],
    Posted: ["Voided"],
    Voided: []
  }
});

/**
 * The inspection state of a receipt's lots, derived by `refresh_receipt_inspection_status` from the lots each time one changes.
 */
export const receiptInspectionStatus =
  /* @__PURE__ */ defineMachine<ReceiptInspectionStatus>({
    table: "receipt",
    column: "inspectionStatus",
    noun: "receipt",
    states: [
      "Not Required",
      "Pending Inspection",
      "Inspection In Progress",
      "Inspection Passed",
      "Inspection Failed",
      "Partially Passed",
      "Put Away"
    ],
    initial: ["Not Required"],
    moves: {
      "Not Required": [
        "Pending Inspection",
        "Inspection In Progress",
        "Inspection Passed",
        "Inspection Failed",
        "Partially Passed",
        "Put Away"
      ],
      "Pending Inspection": [
        "Not Required",
        "Inspection In Progress",
        "Inspection Passed",
        "Inspection Failed",
        "Partially Passed",
        "Put Away"
      ],
      "Inspection In Progress": [
        "Not Required",
        "Pending Inspection",
        "Inspection Passed",
        "Inspection Failed",
        "Partially Passed",
        "Put Away"
      ],
      "Inspection Passed": [
        "Not Required",
        "Pending Inspection",
        "Inspection In Progress",
        "Inspection Failed",
        "Partially Passed",
        "Put Away"
      ],
      "Inspection Failed": [
        "Not Required",
        "Pending Inspection",
        "Inspection In Progress",
        "Inspection Passed",
        "Partially Passed",
        "Put Away"
      ],
      "Partially Passed": [
        "Not Required",
        "Pending Inspection",
        "Inspection In Progress",
        "Inspection Passed",
        "Inspection Failed",
        "Put Away"
      ],
      "Put Away": [
        "Not Required",
        "Pending Inspection",
        "Inspection In Progress",
        "Inspection Passed",
        "Inspection Failed",
        "Partially Passed"
      ]
    }
  });

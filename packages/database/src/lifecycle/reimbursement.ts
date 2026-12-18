// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type ReimbursementStatus = Database["public"]["Enums"]["reimbursementStatus"];

/** A reimbursement staged from a spend platform: posted, then voided. */
export const reimbursementStatus = /* @__PURE__ */ defineMachine<
  ReimbursementStatus,
  "locked"
>({
  table: "reimbursement",
  column: "status",
  noun: "reimbursement",
  states: ["Draft", "Posted", "Voided"],
  initial: ["Draft"],
  moves: {
    Draft: ["Posted"],
    Posted: ["Voided"],
    Voided: []
  },
  sets: {
    locked: ["Posted", "Voided"]
  }
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type Status = Database["public"]["Enums"]["bankReconciliationStatus"];

export const bankReconciliationStatus = /* @__PURE__ */ defineMachine<Status>({
  table: "bankReconciliation",
  column: "status",
  noun: "bank reconciliation",
  states: ["In Progress", "Completed"],
  initial: ["In Progress"],
  moves: {
    "In Progress": ["Completed"],
    Completed: ["In Progress"]
  }
});

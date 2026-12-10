// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type HelpCallStatus = Database["public"]["Enums"]["helpCallStatus"];

/**
 * An operator's call for help: acknowledged and resolved by a responder, or
 * cancelled by its caller. A responder who arrives and fixes it at once
 * resolves straight from Open.
 */
export const helpCallStatus = /* @__PURE__ */ defineMachine<
  HelpCallStatus,
  "active"
>({
  table: "helpCall",
  column: "status",
  noun: "help call",
  states: ["Open", "Acknowledged", "Resolved", "Cancelled"],
  initial: ["Open"],
  moves: {
    Open: ["Acknowledged", "Resolved", "Cancelled"],
    Acknowledged: ["Resolved", "Cancelled"],
    Resolved: [],
    Cancelled: []
  },
  sets: {
    // The partial unique index `helpCall_active_unique` uses the same states.
    active: ["Open", "Acknowledged"]
  }
});

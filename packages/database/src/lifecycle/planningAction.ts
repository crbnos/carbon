// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type PlanningActionStatus = Database["public"]["Enums"]["planningActionStatus"];

/** A planning suggestion: dismissed or actioned, and reopened. */
export const planningActionStatus =
  /* @__PURE__ */ defineMachine<PlanningActionStatus>({
    table: "planningAction",
    column: "status",
    noun: "planning action",
    states: ["Open", "Dismissed", "Actioned"],
    initial: ["Open"],
    moves: {
      Open: ["Dismissed", "Actioned"],
      // `reopenDismissedPlanningActions`; an order that answers a dismissed
      // suggestion settles it (`settleNewSupplyPlanningActions`).
      Dismissed: ["Open", "Actioned"],
      // `reopenPlanningActions`.
      Actioned: ["Open"]
    }
  });

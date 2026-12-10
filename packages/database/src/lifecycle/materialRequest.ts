// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type MaterialRequestStatus =
  Database["public"]["Enums"]["materialRequestStatus"];

/**
 * A material request: resolved (delivered or closed) or dismissed by a line
 * feeder, or cancelled by its requester.
 */
export const materialRequestStatus =
  /* @__PURE__ */ defineMachine<MaterialRequestStatus>({
    table: "materialRequest",
    column: "status",
    noun: "material request",
    states: ["Open", "Resolved", "Dismissed", "Cancelled"],
    initial: ["Open"],
    moves: {
      Open: ["Resolved", "Dismissed", "Cancelled"],
      Resolved: [],
      Dismissed: [],
      Cancelled: []
    }
  });

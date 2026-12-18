// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type PickingListLineStatus =
  Database["public"]["Enums"]["pickingListLineStatus"];

/**
 * One line of a picking list: picked, short or back to Pending by an unpick; cancelled with its list.
 */
export const pickingListLineStatus =
  /* @__PURE__ */ defineMachine<PickingListLineStatus>({
    table: "pickingListLine",
    column: "status",
    noun: "picking list line",
    states: ["Pending", "Picked", "Short", "Cancelled"],
    initial: ["Pending"],
    moves: {
      Pending: ["Picked", "Short", "Cancelled"],
      Picked: ["Pending", "Short", "Cancelled"],
      Short: ["Pending", "Picked", "Cancelled"],
      Cancelled: []
    }
  });

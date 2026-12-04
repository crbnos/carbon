// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type TrackedEntityStatus = Database["public"]["Enums"]["trackedEntityStatus"];

/** The unit's status a ledger row records. A ledger row is never moved. */
export const itemLedgerTrackedEntityStatus =
  /* @__PURE__ */ defineMachine<TrackedEntityStatus>({
    table: "itemLedger",
    column: "trackedEntityStatus",
    noun: "ledger row",
    states: [
      "Available",
      "Reserved",
      "On Hold",
      "Consumed",
      "Rejected",
      "Scrapped"
    ],
    initial: [
      "Available",
      "Reserved",
      "On Hold",
      "Consumed",
      "Rejected",
      "Scrapped"
    ],
    moves: {
      Available: [],
      Reserved: [],
      "On Hold": [],
      Consumed: [],
      Rejected: [],
      Scrapped: []
    }
  });

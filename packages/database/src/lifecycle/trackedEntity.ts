// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type TrackedEntityStatus = Database["public"]["Enums"]["trackedEntityStatus"];

/**
 * Where one serial or batch is in stock; receipts, shipments, issues, scrap, inspections and their voids and reversals all move it.
 *
 * Every state is reached by a named operation and left by one (an unscrap, an unissue, a shipment or receipt void, a release from inspection), so no state is final. No update writes Reserved: a row is inserted Reserved for a job's make method.
 */
export const trackedEntityStatus = /* @__PURE__ */ defineMachine<
  TrackedEntityStatus,
  | "shippable"
  | "shippableOnSalesReturn"
  | "shippableOnPurchaseReturn"
  | "inspectable"
  | "spent"
>({
  table: "trackedEntity",
  column: "status",
  noun: "tracked entity",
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
    Available: ["On Hold", "Consumed", "Rejected", "Scrapped"],
    Reserved: ["Available", "On Hold", "Consumed", "Rejected", "Scrapped"],
    "On Hold": ["Available", "Consumed", "Rejected", "Scrapped"],
    Consumed: ["Available", "On Hold", "Rejected", "Scrapped"],
    Rejected: ["Available", "On Hold", "Consumed", "Scrapped"],
    Scrapped: ["Available", "On Hold", "Consumed", "Rejected"]
  },
  sets: {
    shippable: ["Available"],
    shippableOnSalesReturn: ["Available", "On Hold"],
    shippableOnPurchaseReturn: ["Available", "Rejected"],
    inspectable: ["Available", "On Hold"],
    spent: ["Consumed", "Rejected", "Scrapped"]
  }
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type PurchaseRequisitionStatus =
  Database["public"]["Enums"]["purchaseRequisitionStatus"];

/**
 * A purchase requisition: ordered onto a PO line by a buyer, dismissed by a
 * buyer, or cancelled by its requester. Ordered holds exactly while it points
 * at a PO line (`purchaseRequisition_ordered_check`); deleting that line moves
 * it back to Open (`reopenOrderedPurchaseRequisitions`).
 */
export const purchaseRequisitionStatus = /* @__PURE__ */ defineMachine<
  PurchaseRequisitionStatus,
  "live"
>({
  table: "purchaseRequisition",
  column: "status",
  noun: "purchase requisition",
  states: ["Open", "Ordered", "Dismissed", "Cancelled"],
  initial: ["Open"],
  moves: {
    Open: ["Ordered", "Dismissed", "Cancelled"],
    Ordered: ["Open"],
    Dismissed: [],
    Cancelled: []
  },
  sets: {
    // To order or on order: a material request has at most one of these.
    live: ["Open", "Ordered"]
  }
});

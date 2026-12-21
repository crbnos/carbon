// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type PurchaseRequisitionStatus =
  Database["public"]["Enums"]["purchaseRequisitionStatus"];

/**
 * A purchase requisition: ordered onto a PO line by a buyer, received when
 * that line is, dismissed by a buyer, or cancelled by its requester. Ordered
 * holds only while it points at a PO line (`purchaseRequisition_ordered_check`);
 * deleting that line moves it back to Open (`releasePurchaseRequisitions`).
 * Receiving follows the line both ways (`syncReceivedPurchaseRequisitions`):
 * Received once its quantity, the whole line, or part of a closed line came
 * in; back to Ordered when a void or a raised quantity undoes that.
 */
export const purchaseRequisitionStatus = /* @__PURE__ */ defineMachine<
  PurchaseRequisitionStatus,
  "standing"
>({
  table: "purchaseRequisition",
  column: "status",
  noun: "purchase requisition",
  states: ["Open", "Ordered", "Received", "Dismissed", "Cancelled"],
  initial: ["Open"],
  moves: {
    Open: ["Ordered", "Dismissed", "Cancelled"],
    Ordered: ["Open", "Received"],
    Received: ["Ordered"],
    Dismissed: [],
    Cancelled: []
  },
  sets: {
    // To order, on order or received: a material request has at most one of
    // these, so a second ask for it never buys the part twice.
    standing: ["Open", "Ordered", "Received"]
  }
});

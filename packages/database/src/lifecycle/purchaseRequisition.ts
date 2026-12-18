// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type PurchaseRequisitionStatus =
  Database["public"]["Enums"]["purchaseRequisitionStatus"];

/**
 * A purchase requisition: dismissed by a buyer or cancelled by its requester.
 * Ordered is not a status: an Open request is ordered while it points at a
 * PO line.
 */
export const purchaseRequisitionStatus =
  /* @__PURE__ */ defineMachine<PurchaseRequisitionStatus>({
    table: "purchaseRequisition",
    column: "status",
    noun: "purchase requisition",
    states: ["Open", "Dismissed", "Cancelled"],
    initial: ["Open"],
    moves: {
      Open: ["Dismissed", "Cancelled"],
      Dismissed: [],
      Cancelled: []
    }
  });

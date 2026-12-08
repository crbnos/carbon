// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type PurchaseRequestStatus =
  Database["public"]["Enums"]["purchaseRequestStatus"];

/**
 * A purchase request: dismissed by a buyer or cancelled by its requester.
 * Ordered is not a status: an Open request is ordered while it points at a
 * PO line.
 */
export const purchaseRequestStatus =
  /* @__PURE__ */ defineMachine<PurchaseRequestStatus>({
    table: "purchaseRequest",
    column: "status",
    noun: "purchase request",
    states: ["Open", "Dismissed", "Cancelled"],
    initial: ["Open"],
    moves: {
      Open: ["Dismissed", "Cancelled"],
      Dismissed: [],
      Cancelled: []
    }
  });

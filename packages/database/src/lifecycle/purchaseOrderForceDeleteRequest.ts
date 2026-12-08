// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type PurchaseOrderStatus = Database["public"]["Enums"]["purchaseOrderStatus"];
type PurchaseOrderForceDeleteStatus =
  Database["public"]["Enums"]["purchaseOrderForceDeleteStatus"];

/**
 * The purchase order's status when the force delete was requested: a snapshot written on insert and never moved.
 */
export const purchaseOrderForceDeleteRequestPurchaseOrderStatus =
  /* @__PURE__ */ defineMachine<PurchaseOrderStatus>({
    table: "purchaseOrderForceDeleteRequest",
    column: "purchaseOrderStatus",
    noun: "purchase order force delete request",
    states: [
      "Draft",
      "To Review",
      "Rejected",
      "To Receive",
      "To Receive and Invoice",
      "To Invoice",
      "Completed",
      "Closed",
      "Planned",
      "Needs Approval"
    ],
    initial: [
      "Draft",
      "To Review",
      "Rejected",
      "To Receive",
      "To Receive and Invoice",
      "To Invoice",
      "Completed",
      "Closed",
      "Planned",
      "Needs Approval"
    ],
    moves: {
      Draft: [],
      "To Review": [],
      Rejected: [],
      "To Receive": [],
      "To Receive and Invoice": [],
      "To Invoice": [],
      Completed: [],
      Closed: [],
      Planned: [],
      "Needs Approval": []
    }
  });

/**
 * A request to force delete a purchase order: claimed while it runs (Approving), executed, rejected or cancelled.
 */
export const purchaseOrderForceDeleteRequestStatus =
  /* @__PURE__ */ defineMachine<PurchaseOrderForceDeleteStatus>({
    table: "purchaseOrderForceDeleteRequest",
    column: "status",
    noun: "force delete request",
    states: ["Pending", "Approving", "Executed", "Rejected", "Cancelled"],
    initial: ["Pending"],
    moves: {
      Pending: ["Approving", "Executed", "Rejected", "Cancelled"],
      Approving: ["Pending", "Executed", "Rejected", "Cancelled"],
      Executed: [],
      Rejected: [],
      Cancelled: []
    }
  });

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type PurchaseOrderStatus = Database["public"]["Enums"]["purchaseOrderStatus"];

/**
 * A purchase order's progress: finalized or approved into a released status derived from its lines, reopened, closed, or mirrored from an accounting provider.
 *
 * To Review is written only by the Xero pull (SUBMITTED).
 */
export const purchaseOrderStatus = /* @__PURE__ */ defineMachine<
  PurchaseOrderStatus,
  | "open"
  | "locked"
  | "released"
  | "amendable"
  | "invoiceable"
  | "editLocked"
  | "received"
  | "planningEditable"
  | "reopenTo"
  | "staging"
>({
  table: "purchaseOrder",
  column: "status",
  noun: "purchase order",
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
  initial: ["Draft", "Planned"],
  moves: {
    Draft: [
      "To Review",
      "To Receive",
      "To Receive and Invoice",
      "To Invoice",
      "Completed",
      "Closed",
      "Planned",
      "Needs Approval"
    ],
    "To Review": ["Draft", "To Receive", "Completed", "Closed", "Planned"],
    // `reopenPurchaseOrder` to Draft or Planned, `closePurchaseOrderAndApprovals`, and `restorePurchaseOrderVersion` back to the approved version.
    Rejected: [
      "Draft",
      "To Receive",
      "To Receive and Invoice",
      "To Invoice",
      "Completed",
      "Closed",
      "Planned"
    ],
    "To Receive": [
      "Draft",
      "To Review",
      "To Receive and Invoice",
      "To Invoice",
      "Completed",
      "Closed",
      "Planned",
      "Needs Approval"
    ],
    "To Receive and Invoice": [
      "Draft",
      "To Review",
      "To Receive",
      "To Invoice",
      "Completed",
      "Closed",
      "Planned",
      "Needs Approval"
    ],
    "To Invoice": [
      "Draft",
      "To Review",
      "To Receive",
      "To Receive and Invoice",
      "Completed",
      "Closed",
      "Planned",
      "Needs Approval"
    ],
    // A receipt void (`postReceipt`), `restorePurchaseOrderReceived` or `restorePurchaseOrderInvoiced` derives the open status back; `reopenPurchaseOrder`; `closePurchaseOrderAndApprovals`.
    Completed: [
      "Draft",
      "To Receive",
      "To Receive and Invoice",
      "To Invoice",
      "Closed",
      "Planned"
    ],
    // `reopenPurchaseOrder` (or `reopenPurchaseOrderAsRevision`).
    Closed: ["Draft", "Planned"],
    Planned: [
      "Draft",
      "To Review",
      "To Receive",
      "To Receive and Invoice",
      "To Invoice",
      "Completed",
      "Closed",
      "Needs Approval"
    ],
    "Needs Approval": [
      "Draft",
      "To Review",
      "Rejected",
      "To Receive",
      "To Receive and Invoice",
      "To Invoice",
      "Completed",
      "Closed",
      "Planned"
    ]
  },
  sets: {
    open: [
      "Draft",
      "To Review",
      "To Receive",
      "To Receive and Invoice",
      "To Invoice",
      "Planned",
      "Needs Approval"
    ],
    locked: [
      "To Receive",
      "To Receive and Invoice",
      "To Invoice",
      "Completed",
      "Closed"
    ],
    released: [
      "To Receive",
      "To Receive and Invoice",
      "To Invoice",
      "Completed"
    ],
    amendable: ["To Receive", "To Receive and Invoice", "To Invoice"],
    invoiceable: [
      "To Receive",
      "To Receive and Invoice",
      "To Invoice",
      "Completed",
      "Closed"
    ],
    editLocked: ["Completed", "Closed", "Needs Approval"],
    received: ["To Invoice", "Completed", "Closed"],
    planningEditable: ["Draft", "Planned"],
    reopenTo: ["Draft", "Planned"],
    // Before the order goes to the supplier: its lines may still be repriced or moved to another order.
    staging: ["Draft", "Planned"]
  }
});

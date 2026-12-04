// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type SalesOrderStatus = Database["public"]["Enums"]["salesOrderStatus"];

/**
 * A sales order's progress: set from its header, derived from its lines as shipments and invoices post and void, reopened to Draft.
 */
export const salesOrderStatus = /* @__PURE__ */ defineMachine<
  SalesOrderStatus,
  "open" | "locked" | "nonAdvancing"
>({
  table: "salesOrder",
  column: "status",
  noun: "sales order",
  states: [
    "Draft",
    "Needs Approval",
    "Confirmed",
    "In Progress",
    "Completed",
    "Invoiced",
    "Cancelled",
    "Closed",
    "To Ship and Invoice",
    "To Ship",
    "To Invoice"
  ],
  initial: [
    "Draft",
    "Needs Approval",
    "Confirmed",
    "Completed",
    "Cancelled",
    "To Ship and Invoice",
    "To Invoice"
  ],
  moves: {
    Draft: [
      "Needs Approval",
      "Confirmed",
      "In Progress",
      "Completed",
      "Invoiced",
      "Cancelled",
      "Closed",
      "To Ship and Invoice",
      "To Ship",
      "To Invoice"
    ],
    "Needs Approval": [
      "Draft",
      "Confirmed",
      "In Progress",
      "Completed",
      "Invoiced",
      "Cancelled",
      "Closed",
      "To Ship and Invoice",
      "To Ship",
      "To Invoice"
    ],
    Confirmed: [
      "Draft",
      "Needs Approval",
      "In Progress",
      "Completed",
      "Invoiced",
      "Cancelled",
      "Closed",
      "To Ship and Invoice",
      "To Ship",
      "To Invoice"
    ],
    "In Progress": [
      "Draft",
      "Needs Approval",
      "Confirmed",
      "Completed",
      "Invoiced",
      "Cancelled",
      "Closed",
      "To Ship and Invoice",
      "To Ship",
      "To Invoice"
    ],
    // Reopen to Draft; a shipment void (`postShipment`), an invoice void (`postSalesInvoice`) or `restoreSalesOrderInvoiced` derives the open status back.
    Completed: ["Draft", "To Ship and Invoice", "To Ship", "To Invoice"],
    // Reopen (`SalesOrderHeader`, through `setSalesOrderStatus`).
    Invoiced: ["Draft"],
    // Reopen (`SalesOrderHeader`, through `setSalesOrderStatus`).
    Cancelled: ["Draft"],
    // Reopen (`SalesOrderHeader`, through `setSalesOrderStatus`).
    Closed: ["Draft"],
    "To Ship and Invoice": [
      "Draft",
      "Needs Approval",
      "Confirmed",
      "In Progress",
      "Completed",
      "Invoiced",
      "Cancelled",
      "Closed",
      "To Ship",
      "To Invoice"
    ],
    "To Ship": [
      "Draft",
      "Needs Approval",
      "Confirmed",
      "In Progress",
      "Completed",
      "Invoiced",
      "Cancelled",
      "Closed",
      "To Ship and Invoice",
      "To Invoice"
    ],
    "To Invoice": [
      "Draft",
      "Needs Approval",
      "Confirmed",
      "In Progress",
      "Completed",
      "Invoiced",
      "Cancelled",
      "Closed",
      "To Ship and Invoice",
      "To Ship"
    ]
  },
  sets: {
    open: [
      "Draft",
      "Needs Approval",
      "Confirmed",
      "In Progress",
      "To Ship and Invoice",
      "To Ship",
      "To Invoice"
    ],
    locked: [
      "Completed",
      "Cancelled",
      "Closed",
      "To Ship and Invoice",
      "To Ship",
      "To Invoice"
    ],
    nonAdvancing: ["Draft", "Needs Approval", "Cancelled", "Closed"]
  }
});

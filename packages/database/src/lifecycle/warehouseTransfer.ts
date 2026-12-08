// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type WarehouseTransferStatus =
  Database["public"]["Enums"]["warehouseTransferStatus"];

/**
 * A warehouse transfer's progress, derived from its shipment and receipt as they post and void, or set from its header.
 */
export const warehouseTransferStatus = /* @__PURE__ */ defineMachine<
  WarehouseTransferStatus,
  "locked"
>({
  table: "warehouseTransfer",
  column: "status",
  noun: "warehouse transfer",
  states: [
    "Draft",
    "To Ship and Receive",
    "To Ship",
    "To Receive",
    "Completed",
    "Cancelled"
  ],
  initial: ["Draft"],
  moves: {
    Draft: [
      "To Ship and Receive",
      "To Ship",
      "To Receive",
      "Completed",
      "Cancelled"
    ],
    "To Ship and Receive": [
      "Draft",
      "To Ship",
      "To Receive",
      "Completed",
      "Cancelled"
    ],
    "To Ship": [
      "Draft",
      "To Ship and Receive",
      "To Receive",
      "Completed",
      "Cancelled"
    ],
    "To Receive": [
      "Draft",
      "To Ship and Receive",
      "To Ship",
      "Completed",
      "Cancelled"
    ],
    // Reopen (`WarehouseTransferHeader`) to Draft; a shipment or receipt void derives the open status back.
    Completed: ["Draft", "To Ship and Receive", "To Ship", "To Receive"],
    // Reopen (`WarehouseTransferHeader`).
    Cancelled: ["Draft"]
  },
  sets: {
    locked: [
      "To Ship and Receive",
      "To Ship",
      "To Receive",
      "Completed",
      "Cancelled"
    ]
  }
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type PurchaseReturnOrderStatus =
  Database["public"]["Enums"]["purchaseReturnOrderStatus"];

/**
 * A purchase return order: confirmed, shipped (derived from its lines), short-closed, cancelled, or reopened.
 */
export const purchaseReturnOrderStatus = /* @__PURE__ */ defineMachine<
  PurchaseReturnOrderStatus,
  "locked"
>({
  table: "purchaseReturnOrder",
  column: "status",
  noun: "purchase return order",
  states: ["Draft", "To Ship", "Completed", "Cancelled"],
  initial: ["Draft"],
  moves: {
    Draft: ["To Ship", "Completed", "Cancelled"],
    "To Ship": ["Draft", "Completed", "Cancelled"],
    // A shipment void (`postShipment`).
    Completed: ["To Ship"],
    // `reopenPurchaseReturnOrder`.
    Cancelled: ["Draft"]
  },
  sets: {
    locked: ["Completed", "Cancelled"]
  }
});

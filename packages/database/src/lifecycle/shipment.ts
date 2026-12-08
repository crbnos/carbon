// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type ShipmentStatus = Database["public"]["Enums"]["shipmentStatus"];

/**
 * A shipment's posting: the post claims it (Pending), posts it, and a void voids it.
 */
export const shipmentStatus = /* @__PURE__ */ defineMachine<ShipmentStatus>({
  table: "shipment",
  column: "status",
  noun: "shipment",
  states: ["Draft", "Pending", "Posted", "Voided"],
  initial: ["Draft", "Posted"],
  moves: {
    Draft: ["Pending", "Posted"],
    Pending: ["Draft", "Posted"],
    Posted: ["Voided"],
    Voided: []
  }
});

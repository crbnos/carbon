// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type SalesOrderLineStatus = Database["public"]["Enums"]["salesOrderLineStatus"];
type DeliveryDateStatus = Database["public"]["Enums"]["deliveryDateStatus"];

/**
 * A sales order line's status. Only an insert writes it (Ordered).
 *
 * No code moves it: In Progress and Completed have no incoming move.
 */
export const salesOrderLineStatus =
  /* @__PURE__ */ defineMachine<SalesOrderLineStatus>({
    table: "salesOrderLine",
    column: "status",
    noun: "sales order line",
    states: ["Ordered", "In Progress", "Completed"],
    initial: ["Ordered"],
    moves: {
      Ordered: [],
      "In Progress": [],
      Completed: []
    }
  });

/**
 * Whether a line met its promised date, recomputed from its shipments each time they change.
 */
export const salesOrderLineDeliveryDateStatus =
  /* @__PURE__ */ defineMachine<DeliveryDateStatus>({
    table: "salesOrderLine",
    column: "deliveryDateStatus",
    noun: "sales order line",
    states: ["Met", "Missed", "Pending"],
    initial: ["Met", "Missed", "Pending"],
    moves: {
      Met: ["Missed", "Pending"],
      Missed: ["Met", "Pending"],
      Pending: ["Met", "Missed"]
    }
  });

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type PlannedOrderStatus = Database["public"]["Enums"]["plannedOrderStatus"];

/**
 * A planned order MRP wrote: firmed by a planner, unfirmed
 * (`unfirmPlannedOrder`), and converted into a job or purchase order
 * (`convertPlannedOrdersForActions`).
 */
export const plannedOrderStatus = /* @__PURE__ */ defineMachine<
  PlannedOrderStatus,
  "editable"
>({
  table: "plannedOrder",
  column: "status",
  noun: "planned order",
  states: ["Planned", "Firm", "Converted"],
  initial: ["Planned"],
  moves: {
    Planned: ["Firm", "Converted"],
    Firm: ["Planned", "Converted"],
    Converted: []
  },
  sets: {
    editable: ["Planned", "Firm"]
  }
});

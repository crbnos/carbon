// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type MaintenanceDispatchStatus =
  Database["public"]["Enums"]["maintenanceDispatchStatus"];

/**
 * A maintenance dispatch: assigned, worked, completed or cancelled from the ERP or the MES, and reopened.
 */
export const maintenanceDispatchStatus = /* @__PURE__ */ defineMachine<
  MaintenanceDispatchStatus,
  "locked"
>({
  table: "maintenanceDispatch",
  column: "status",
  noun: "maintenance dispatch",
  states: ["Open", "Assigned", "In Progress", "Completed", "Cancelled"],
  initial: ["Open", "Assigned", "In Progress", "Completed"],
  moves: {
    Open: ["Assigned", "In Progress", "Completed", "Cancelled"],
    Assigned: ["Open", "In Progress", "Completed", "Cancelled"],
    "In Progress": ["Open", "Assigned", "Completed", "Cancelled"],
    // Reopen: `setMaintenanceDispatchStatus` takes any status so a closed dispatch can be reopened.
    Completed: ["Open"],
    // Reopen: `setMaintenanceDispatchStatus` takes any status so a closed dispatch can be reopened.
    Cancelled: ["Open"]
  },
  sets: {
    locked: ["Completed", "Cancelled"]
  }
});

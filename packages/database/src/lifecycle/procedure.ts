// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type ProcedureStatus = Database["public"]["Enums"]["procedureStatus"];

/**
 * A procedure version, set from the procedure; activating one archives the active one.
 */
export const procedureStatus = /* @__PURE__ */ defineMachine<ProcedureStatus>({
  table: "procedure",
  column: "status",
  noun: "procedure version",
  states: ["Draft", "Active", "Archived"],
  initial: ["Draft"],
  moves: {
    Draft: ["Active", "Archived"],
    Active: ["Draft", "Archived"],
    Archived: ["Draft", "Active"]
  }
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type MachineState = Database["public"]["Enums"]["machineState"];

/**
 * The state one logged machine state change records. A row is inserted and never moved.
 */
export const machineStateChangeState =
  /* @__PURE__ */ defineMachine<MachineState>({
    table: "machineStateChange",
    column: "state",
    noun: "machine state change",
    states: ["Running", "Idle", "Down", "Offline"],
    initial: ["Running", "Idle", "Down", "Offline"],
    moves: {
      Running: [],
      Idle: [],
      Down: [],
      Offline: []
    }
  });

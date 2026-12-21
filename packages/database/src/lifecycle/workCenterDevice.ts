// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type MachineState = Database["public"]["Enums"]["machineState"];

/** A machine's current state, mirrored from its OEE device. */
export const workCenterDeviceCurrentState =
  /* @__PURE__ */ defineMachine<MachineState>({
    table: "workCenterDevice",
    column: "currentState",
    noun: "work center device",
    states: ["Running", "Idle", "Down", "Offline"],
    initial: ["Running", "Idle", "Down", "Offline"],
    moves: {
      Running: ["Idle", "Down", "Offline"],
      Idle: ["Running", "Down", "Offline"],
      Down: ["Running", "Idle", "Offline"],
      Offline: ["Running", "Idle", "Down"]
    }
  });

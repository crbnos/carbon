// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type TrainingStatus = Database["public"]["Enums"]["trainingStatus"];

/**
 * A training's status, set from the training and reopened to Draft from its header.
 */
export const trainingStatus = /* @__PURE__ */ defineMachine<TrainingStatus>({
  table: "training",
  column: "status",
  noun: "training",
  states: ["Draft", "Active", "Archived"],
  initial: ["Draft"],
  moves: {
    Draft: ["Active", "Archived"],
    Active: ["Draft", "Archived"],
    Archived: ["Draft", "Active"]
  }
});

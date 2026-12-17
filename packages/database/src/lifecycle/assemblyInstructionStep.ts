// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type AssemblyStepStatus = Database["public"]["Enums"]["assemblyStepStatus"];

/** An assembly instruction step's review state, set from the step. */
export const assemblyInstructionStepStatus =
  /* @__PURE__ */ defineMachine<AssemblyStepStatus>({
    table: "assemblyInstructionStep",
    column: "status",
    noun: "assembly step",
    states: ["Todo", "Review", "Done"],
    initial: ["Todo", "Review"],
    moves: {
      Todo: ["Review", "Done"],
      Review: ["Todo", "Done"],
      Done: ["Todo", "Review"]
    }
  });

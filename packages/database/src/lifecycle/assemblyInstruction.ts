// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type AssemblyInstructionStatus =
  Database["public"]["Enums"]["assemblyInstructionStatus"];

/**
 * An assembly instruction version: published (which archives the published one) or set from its header.
 */
export const assemblyInstructionStatus =
  /* @__PURE__ */ defineMachine<AssemblyInstructionStatus>({
    table: "assemblyInstruction",
    column: "status",
    noun: "assembly instruction version",
    states: ["Draft", "Published", "Archived"],
    initial: ["Draft"],
    moves: {
      Draft: ["Published", "Archived"],
      Published: ["Draft", "Archived"],
      // `activateAssemblyInstructionVersion`.
      Archived: ["Published"]
    }
  });

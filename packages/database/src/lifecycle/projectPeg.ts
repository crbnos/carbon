// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type ProjectPegState = Database["public"]["Enums"]["projectPegState"];

/**
 * How firm a supply peg is. A peg row is never moved: hardening or softening supersedes it and inserts a new row.
 */
export const projectPegState = /* @__PURE__ */ defineMachine<ProjectPegState>({
  table: "projectPeg",
  column: "state",
  noun: "peg",
  states: ["Soft", "Hard", "Manual"],
  initial: ["Soft", "Hard", "Manual"],
  moves: {
    Soft: [],
    Hard: [],
    Manual: []
  }
});

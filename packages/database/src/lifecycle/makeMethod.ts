// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type MakeMethodStatus = Database["public"]["Enums"]["makeMethodStatus"];

/**
 * A make method version: released (made Active), then archived when the next
 * release replaces it. An archived version is never switched back on: its
 * content comes back as a new Draft, released under the next label.
 */
export const makeMethodStatus = /* @__PURE__ */ defineMachine<MakeMethodStatus>(
  {
    table: "makeMethod",
    column: "status",
    noun: "make method version",
    states: ["Draft", "Active", "Archived"],
    initial: ["Draft"],
    moves: {
      Draft: ["Active"],
      Active: ["Archived"],
      // Never switched back on: its content comes back as a new Draft.
      Archived: []
    }
  }
);

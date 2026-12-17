// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type MakeMethodStatus = Database["public"]["Enums"]["makeMethodStatus"];

/**
 * A make method version: activated, archived when another version is
 * activated, and restored from the archive.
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
      // `activateMethodVersion` restores an archived version.
      Archived: ["Active"]
    }
  }
);

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type PartialIdTagStatus = Database["public"]["Enums"]["partialIdTagStatus"];

/** A partial ID tag: Active until an operator voids it. A void tag stays. */
export const partialIdTagStatus =
  /* @__PURE__ */ defineMachine<PartialIdTagStatus>({
    table: "partialIdTag",
    column: "status",
    noun: "partial ID tag",
    states: ["Active", "Void"],
    initial: ["Active"],
    moves: {
      Active: ["Void"],
      Void: []
    }
  });

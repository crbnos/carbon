// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type ProjectBorrowStatus = Database["public"]["Enums"]["projectBorrowStatus"];

/** A borrow between projects: paid back by a later transfer. */
export const projectBorrowStatus =
  /* @__PURE__ */ defineMachine<ProjectBorrowStatus>({
    table: "projectBorrow",
    column: "status",
    noun: "project borrow",
    states: ["Open", "Paid Back"],
    initial: ["Open"],
    moves: {
      Open: ["Paid Back"],
      "Paid Back": []
    }
  });

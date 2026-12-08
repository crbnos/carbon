// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type MemoStatus = Database["public"]["Enums"]["memoStatus"];

/** A credit or debit memo: posted, then voided. */
export const memoStatus = /* @__PURE__ */ defineMachine<MemoStatus>({
  table: "memo",
  column: "status",
  noun: "memo",
  states: ["Draft", "Posted", "Voided"],
  initial: ["Draft"],
  moves: {
    Draft: ["Posted"],
    Posted: ["Voided"],
    Voided: []
  }
});

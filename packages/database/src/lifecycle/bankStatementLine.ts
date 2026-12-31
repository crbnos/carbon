// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type Status = Database["public"]["Enums"]["bankStatementLineStatus"];

export const bankStatementLineMatchStatus =
  /* @__PURE__ */ defineMachine<Status>({
    table: "bankStatementLine",
    column: "matchStatus",
    noun: "bank statement line",
    states: ["Unmatched", "Matched", "Excluded"],
    initial: ["Unmatched"],
    moves: {
      Unmatched: ["Matched", "Excluded"],
      Matched: ["Unmatched"],
      Excluded: ["Unmatched"]
    }
  });

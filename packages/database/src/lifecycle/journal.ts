// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type JournalEntryStatus = Database["public"]["Enums"]["journalEntryStatus"];

/**
 * A journal entry's posting: inserted Draft, Posted or Provisional (before the accounting cutover); reversed, promoted or superseded after.
 */
export const journalStatus = /* @__PURE__ */ defineMachine<
  JournalEntryStatus,
  "gl" | "document" | "openItem" | "preCutover"
>({
  table: "journal",
  column: "status",
  noun: "journal",
  states: ["Draft", "Posted", "Reversed", "Provisional", "Superseded"],
  initial: ["Draft", "Posted", "Provisional"],
  moves: {
    Draft: ["Posted"],
    Posted: ["Reversed"],
    Reversed: [],
    Provisional: ["Posted", "Superseded"],
    Superseded: []
  },
  sets: {
    gl: ["Posted", "Reversed"],
    document: ["Posted", "Reversed", "Provisional"],
    openItem: ["Posted", "Provisional"],
    preCutover: ["Provisional", "Superseded"]
  }
});

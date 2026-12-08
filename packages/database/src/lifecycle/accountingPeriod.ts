// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type PeriodCloseStatus = Database["public"]["Enums"]["periodCloseStatus"];

/**
 * An accounting period's close: locked and unlocked, closed from Locked (or by the accounting enable), reopened.
 */
export const accountingPeriodCloseStatus =
  /* @__PURE__ */ defineMachine<PeriodCloseStatus>({
    table: "accountingPeriod",
    column: "closeStatus",
    noun: "accounting period",
    states: ["Open", "Locked", "Closed"],
    initial: ["Open"],
    moves: {
      Open: ["Locked", "Closed"],
      Locked: ["Open", "Closed"],
      // `reopenAccountingPeriod`.
      Closed: ["Open"]
    }
  });

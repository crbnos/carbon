// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type ChargeStatus = Database["public"]["Enums"]["chargeStatus"];

/** A card charge staged from a spend platform: posted, then voided. */
export const chargeStatus = /* @__PURE__ */ defineMachine<ChargeStatus>({
  table: "charge",
  column: "status",
  noun: "card charge",
  states: ["Draft", "Posted", "Voided"],
  initial: ["Draft"],
  moves: {
    Draft: ["Posted"],
    Posted: ["Voided"],
    Voided: []
  }
});

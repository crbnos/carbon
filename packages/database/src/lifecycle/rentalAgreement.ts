// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type RentalAgreementStatus =
  Database["public"]["Enums"]["rentalAgreementStatus"];

/** A rental agreement: activated, closed or cancelled. */
export const rentalAgreementStatus = /* @__PURE__ */ defineMachine<
  RentalAgreementStatus,
  "locked"
>({
  table: "rentalAgreement",
  column: "status",
  noun: "rental agreement",
  states: ["Draft", "Active", "Closed", "Cancelled"],
  initial: ["Draft"],
  moves: {
    Draft: ["Active", "Cancelled"],
    Active: ["Closed", "Cancelled"],
    Closed: [],
    Cancelled: []
  },
  sets: {
    locked: ["Closed", "Cancelled"]
  }
});

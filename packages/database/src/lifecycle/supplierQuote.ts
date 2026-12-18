// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type SupplierQuoteStatus = Database["public"]["Enums"]["supplierQuoteStatus"];

/**
 * A supplier quote: finalized or submitted by the supplier (Active), declined, cancelled with its RFQ, or expired by the daily cleanup.
 */
export const supplierQuoteStatus = /* @__PURE__ */ defineMachine<
  SupplierQuoteStatus,
  "locked"
>({
  table: "supplierQuote",
  column: "status",
  noun: "supplier quote",
  states: ["Active", "Expired", "Draft", "Declined", "Cancelled"],
  initial: ["Draft"],
  moves: {
    Active: ["Expired", "Declined", "Cancelled"],
    Expired: [],
    Draft: ["Active", "Declined", "Cancelled"],
    Declined: [],
    Cancelled: []
  },
  sets: {
    locked: ["Active", "Expired", "Declined", "Cancelled"]
  }
});

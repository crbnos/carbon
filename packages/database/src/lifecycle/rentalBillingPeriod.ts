// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type RentalBillingPeriodStatus =
  Database["public"]["Enums"]["rentalBillingPeriodStatus"];

/**
 * A rental billing period: invoiced by a rental invoice or credit memo, released to Pending when that document is voided or deleted.
 */
export const rentalBillingPeriodStatus =
  /* @__PURE__ */ defineMachine<RentalBillingPeriodStatus>({
    table: "rentalBillingPeriod",
    column: "status",
    noun: "rental billing period",
    states: ["Pending", "Invoiced"],
    initial: ["Pending", "Invoiced"],
    moves: {
      Pending: ["Invoiced"],
      // Release on an invoice or memo void or delete (`releaseRecurringInvoiceStamps`).
      Invoiced: ["Pending"]
    }
  });

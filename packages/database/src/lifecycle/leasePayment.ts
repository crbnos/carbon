// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type LeasePaymentStatus = Database["public"]["Enums"]["leasePaymentStatus"];

/**
 * A scheduled lease payment: invoiced by a drafted bill, released to Pending when that bill is voided, or skipped when paid before opening.
 */
export const leasePaymentStatus =
  /* @__PURE__ */ defineMachine<LeasePaymentStatus>({
    table: "leasePayment",
    column: "status",
    noun: "lease payment",
    states: ["Pending", "Invoiced", "Skipped"],
    initial: ["Pending"],
    moves: {
      Pending: ["Invoiced", "Skipped"],
      // Release on a bill void (`releaseLeasePayments`, `release_lease_payment_of_invoice_line`).
      Invoiced: ["Pending"],
      Skipped: []
    }
  });

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type SalesInvoiceStatus = Database["public"]["Enums"]["salesInvoiceStatus"];

/**
 * A sales invoice: claimed and posted (Submitted), voided, and marked paid by an accounting sync or the cutover.
 *
 * Return, Credit Note Issued and Overdue are never written: the invoice views derive Overdue. The paid states follow the provider's balance, so they move among themselves.
 */
export const salesInvoiceStatus = /* @__PURE__ */ defineMachine<
  SalesInvoiceStatus,
  "locked" | "open" | "swept"
>({
  table: "salesInvoice",
  column: "status",
  noun: "sales invoice",
  states: [
    "Draft",
    "Pending",
    "Submitted",
    "Return",
    "Credit Note Issued",
    "Paid",
    "Partially Paid",
    "Overdue",
    "Voided"
  ],
  initial: ["Draft"],
  moves: {
    Draft: ["Pending", "Submitted", "Paid", "Partially Paid", "Voided"],
    Pending: ["Draft", "Submitted", "Paid", "Partially Paid", "Voided"],
    Submitted: ["Paid", "Partially Paid", "Voided"],
    Return: [],
    "Credit Note Issued": [],
    Paid: ["Submitted", "Partially Paid", "Voided"],
    "Partially Paid": ["Submitted", "Paid", "Voided"],
    Overdue: ["Paid", "Partially Paid", "Voided"],
    Voided: []
  },
  sets: {
    locked: [
      "Pending",
      "Submitted",
      "Return",
      "Credit Note Issued",
      "Paid",
      "Partially Paid",
      "Overdue",
      "Voided"
    ],
    // Posted with a balance left.
    open: ["Submitted", "Partially Paid", "Overdue"],
    swept: ["Submitted", "Paid", "Partially Paid", "Overdue"]
  }
});

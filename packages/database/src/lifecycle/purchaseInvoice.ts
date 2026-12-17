// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type PurchaseInvoiceStatus =
  Database["public"]["Enums"]["purchaseInvoiceStatus"];

/**
 * A purchase invoice (bill): claimed and posted (Open), voided, and its paid state mirrored from an accounting provider or the cutover.
 *
 * Return and Debit Note Issued are never written. The paid states follow the provider's balance, so they move among themselves.
 */
export const purchaseInvoiceStatus = /* @__PURE__ */ defineMachine<
  PurchaseInvoiceStatus,
  "locked" | "open" | "posted" | "swept"
>({
  table: "purchaseInvoice",
  column: "status",
  noun: "purchase invoice",
  states: [
    "Draft",
    "Pending",
    "Open",
    "Return",
    "Debit Note Issued",
    "Paid",
    "Partially Paid",
    "Overdue",
    "Voided"
  ],
  initial: [
    "Draft",
    "Pending",
    "Open",
    "Paid",
    "Partially Paid",
    "Overdue",
    "Voided"
  ],
  moves: {
    Draft: ["Pending", "Open", "Paid", "Partially Paid", "Overdue", "Voided"],
    Pending: ["Draft", "Open", "Paid", "Partially Paid", "Overdue", "Voided"],
    Open: ["Paid", "Partially Paid", "Overdue", "Voided"],
    Return: [],
    "Debit Note Issued": [],
    Paid: ["Open", "Partially Paid", "Overdue", "Voided"],
    "Partially Paid": ["Open", "Paid", "Overdue", "Voided"],
    Overdue: ["Open", "Paid", "Partially Paid", "Voided"],
    Voided: []
  },
  sets: {
    locked: [
      "Pending",
      "Open",
      "Return",
      "Debit Note Issued",
      "Paid",
      "Partially Paid",
      "Overdue",
      "Voided"
    ],
    // Posted with a balance left.
    open: ["Open", "Partially Paid", "Overdue"],
    posted: ["Open", "Paid", "Partially Paid", "Overdue"],
    swept: [
      "Open",
      "Return",
      "Debit Note Issued",
      "Paid",
      "Partially Paid",
      "Overdue"
    ]
  }
});

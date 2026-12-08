// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type RentalAgreementLineStatus =
  Database["public"]["Enums"]["rentalAgreementLineStatus"];

/**
 * A rented unit: on rent when shipped, sold by an invoice, returned, and back on its earlier state when the shipment or invoice is voided.
 */
export const rentalAgreementLineStatus =
  /* @__PURE__ */ defineMachine<RentalAgreementLineStatus>({
    table: "rentalAgreementLine",
    column: "status",
    noun: "rental line",
    states: ["Pending", "On Rent", "Returned", "Sold"],
    initial: ["Pending"],
    moves: {
      // `returnRentalUnit` on a line never delivered just stops its billing.
      Pending: ["On Rent", "Returned"],
      "On Rent": ["Pending", "Returned", "Sold"],
      Returned: [],
      // An invoice void (`postSalesInvoice`).
      Sold: ["On Rent"]
    }
  });

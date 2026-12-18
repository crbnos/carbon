// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type ContractInvoiceStatus =
  Database["public"]["Enums"]["contractInvoiceStatus"];

/**
 * A contract's scheduled invoice: invoiced, released to Planned when its invoice is voided; Billed Externally rows come from an import.
 */
export const customerContractInvoiceStatus =
  /* @__PURE__ */ defineMachine<ContractInvoiceStatus>({
    table: "customerContractInvoice",
    column: "status",
    noun: "contract invoice",
    states: ["Planned", "Invoiced", "Billed Externally"],
    initial: ["Planned", "Billed Externally"],
    moves: {
      Planned: ["Invoiced"],
      // Release on an invoice void (`releaseRecurringInvoiceStamps`).
      Invoiced: ["Planned"],
      "Billed Externally": []
    }
  });

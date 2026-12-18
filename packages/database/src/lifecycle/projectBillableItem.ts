// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type ProjectBillableItemStatus =
  Database["public"]["Enums"]["projectBillableItemStatus"];

/**
 * A project billable item: held, released, written off, billed by a project
 * billing run (`processProjectBillingContract`), and back to Unbilled when its
 * invoice is voided.
 */
export const projectBillableItemStatus =
  /* @__PURE__ */ defineMachine<ProjectBillableItemStatus>({
    table: "projectBillableItem",
    column: "status",
    noun: "billable item",
    states: ["Unbilled", "On Hold", "Billed", "Written Off"],
    initial: ["Unbilled", "On Hold"],
    moves: {
      Unbilled: ["On Hold", "Billed", "Written Off"],
      "On Hold": ["Unbilled", "Written Off"],
      // Release on an invoice void (`postSalesInvoice`, `releaseProjectBillableItemStamps`).
      Billed: ["Unbilled"],
      "Written Off": []
    }
  });

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type ProjectBillableItemStatus =
  Database["public"]["Enums"]["projectBillableItemStatus"];

/**
 * A project billable item: held, released, written off, and back to Unbilled when its invoice is voided.
 *
 * No code writes Billed, so it has no incoming move.
 */
export const projectBillableItemStatus =
  /* @__PURE__ */ defineMachine<ProjectBillableItemStatus>({
    table: "projectBillableItem",
    column: "status",
    noun: "billable item",
    states: ["Unbilled", "On Hold", "Billed", "Written Off"],
    initial: ["Unbilled", "On Hold"],
    moves: {
      Unbilled: ["On Hold", "Written Off"],
      "On Hold": ["Unbilled", "Written Off"],
      // Release on an invoice void (`postSalesInvoice`, `releaseProjectBillableItemStamps`).
      Billed: ["Unbilled"],
      "Written Off": []
    }
  });

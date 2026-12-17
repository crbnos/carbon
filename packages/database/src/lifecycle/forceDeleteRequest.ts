// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type PurchaseOrderForceDeleteStatus =
  Database["public"]["Enums"]["purchaseOrderForceDeleteStatus"];

/**
 * A request to force delete a posted document: claimed while it runs (Approving), executed, rejected or cancelled.
 */
export const forceDeleteRequestStatus =
  /* @__PURE__ */ defineMachine<PurchaseOrderForceDeleteStatus>({
    table: "forceDeleteRequest",
    column: "status",
    noun: "force delete request",
    states: ["Pending", "Approving", "Executed", "Rejected", "Cancelled"],
    initial: ["Pending"],
    moves: {
      Pending: ["Approving", "Executed", "Rejected", "Cancelled"],
      Approving: ["Pending", "Executed", "Rejected", "Cancelled"],
      Executed: [],
      Rejected: [],
      Cancelled: []
    }
  });

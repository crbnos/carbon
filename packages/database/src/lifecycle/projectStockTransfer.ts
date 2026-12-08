// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type ProjectStockTransferStatus =
  Database["public"]["Enums"]["projectStockTransferStatus"];

/**
 * A project stock transfer (`projectStockTransferActionFrom`): approved, posted or cancelled.
 */
export const projectStockTransferStatus =
  /* @__PURE__ */ defineMachine<ProjectStockTransferStatus>({
    table: "projectStockTransfer",
    column: "status",
    noun: "project stock transfer",
    states: ["Draft", "Approved", "Posted", "Cancelled"],
    initial: ["Draft"],
    moves: {
      Draft: ["Approved", "Cancelled"],
      Approved: ["Posted", "Cancelled"],
      Posted: [],
      Cancelled: []
    }
  });

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type InventoryCountStatus = Database["public"]["Enums"]["inventoryCountStatus"];

/**
 * An inventory count: confirmed to Pending, reopened to Draft, and posted.
 */
export const inventoryCountStatus =
  /* @__PURE__ */ defineMachine<InventoryCountStatus>({
    table: "inventoryCount",
    column: "status",
    noun: "inventory count",
    states: ["Draft", "Pending", "Posted"],
    initial: ["Draft"],
    moves: {
      Draft: ["Pending"],
      Pending: ["Draft", "Posted"],
      Posted: []
    }
  });

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type CustomerContractStatus =
  Database["public"]["Enums"]["customerContractStatus"];

/**
 * A customer contract: confirmed to Active, Ended when its term runs out.
 */
export const customerContractStatus =
  /* @__PURE__ */ defineMachine<CustomerContractStatus>({
    table: "customerContract",
    column: "status",
    noun: "customer contract",
    states: ["Draft", "Active", "Ended"],
    initial: ["Draft"],
    moves: {
      Draft: ["Active"],
      Active: ["Ended"],
      Ended: []
    }
  });

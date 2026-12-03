// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type LeaseLineStatus = Database["public"]["Enums"]["leaseLineStatus"];

/**
 * One leased asset: ended by a termination, a purchase or the lease's expiry.
 */
export const leaseLineStatus = /* @__PURE__ */ defineMachine<LeaseLineStatus>({
  table: "leaseLine",
  column: "status",
  noun: "lease asset",
  states: ["Active", "Terminated", "Purchased", "Expired"],
  initial: ["Active"],
  moves: {
    Active: ["Terminated", "Purchased", "Expired"],
    Terminated: [],
    Purchased: [],
    Expired: []
  }
});

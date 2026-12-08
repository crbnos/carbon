// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type ContractFinancingRequestStatus =
  Database["public"]["Enums"]["contractFinancingRequestStatus"];

/** A contract financing request: submitted, approved, paid or withdrawn. */
export const contractFinancingRequestStatus =
  /* @__PURE__ */ defineMachine<ContractFinancingRequestStatus>({
    table: "contractFinancingRequest",
    column: "status",
    noun: "financing request",
    states: ["Draft", "Submitted", "Approved", "Paid", "Withdrawn"],
    initial: ["Draft"],
    moves: {
      Draft: ["Submitted", "Withdrawn"],
      Submitted: ["Approved", "Withdrawn"],
      Approved: ["Paid"],
      // `reopenFinancingRequests`, when the payment is voided.
      Paid: ["Approved"],
      Withdrawn: []
    }
  });

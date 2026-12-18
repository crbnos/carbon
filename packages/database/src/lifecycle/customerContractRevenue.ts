// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type ContractRevenueStatus =
  Database["public"]["Enums"]["contractRevenueStatus"];

/**
 * A contract's revenue month: recognized by a recognition run, back to Planned when the run is reversed.
 */
export const customerContractRevenueStatus =
  /* @__PURE__ */ defineMachine<ContractRevenueStatus>({
    table: "customerContractRevenue",
    column: "status",
    noun: "contract revenue month",
    states: ["Planned", "Recognized", "Recognized Externally"],
    initial: ["Planned", "Recognized Externally"],
    moves: {
      Planned: ["Recognized"],
      // `reverseRevenueRecognitionRun`.
      Recognized: ["Planned"],
      "Recognized Externally": []
    }
  });

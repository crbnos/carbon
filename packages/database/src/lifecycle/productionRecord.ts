// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type ProductionRecordStatus =
  Database["public"]["Enums"]["productionRecordStatus"];

/**
 * A version of a job's production record: saved by Review, frozen by Confirm
 * (`confirmProductionRecordVersion`), and Superseded when its correction is
 * confirmed. The demo datasets insert their version already Confirmed.
 */
export const productionRecordStatus =
  /* @__PURE__ */ defineMachine<ProductionRecordStatus>({
    table: "productionRecord",
    column: "status",
    noun: "production record",
    states: ["Reviewed", "Confirmed", "Superseded"],
    initial: ["Reviewed"],
    moves: {
      Reviewed: ["Confirmed"],
      Confirmed: ["Superseded"],
      Superseded: []
    }
  });

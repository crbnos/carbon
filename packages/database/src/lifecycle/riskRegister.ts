// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";
import { defineMachine } from "./machine";

type RiskStatus = Database["public"]["Enums"]["riskStatus"];

/** A risk's status, set to any status from the risk form. */
export const riskRegisterStatus = /* @__PURE__ */ defineMachine<RiskStatus>({
  table: "riskRegister",
  column: "status",
  noun: "risk",
  states: ["Open", "In Review", "Mitigating", "Closed", "Accepted"],
  initial: ["Open"],
  moves: {
    Open: ["In Review", "Mitigating", "Closed", "Accepted"],
    "In Review": ["Open", "Mitigating", "Closed", "Accepted"],
    Mitigating: ["Open", "In Review", "Closed", "Accepted"],
    Closed: ["Open", "In Review", "Mitigating", "Accepted"],
    Accepted: ["Open", "In Review", "Mitigating", "Closed"]
  }
});

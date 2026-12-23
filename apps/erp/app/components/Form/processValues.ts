// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { batchRuleInitialValues } from "~/modules/resources/resources.models";

/** A new process named `name`, as the create modal starts it. */
export const newProcessValues = (name: string) => ({
  name,
  processType: "Process" as const,
  defaultStandardFactor: "Minutes/Piece" as const,
  completeAllOnScan: false,
  batchable: false,
  batchType: "Sequential" as const,
  requiresAbility: false,
  workCenters: [],
  ...batchRuleInitialValues(null)
});

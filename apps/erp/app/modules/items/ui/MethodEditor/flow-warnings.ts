// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { FlowInput } from "./flow-input";

export type FlowWarningCode =
  | "unreachable-correction"
  | "unlimited-reinspect"
  | "no-work-center"
  | "no-supplier-process"
  | "part-no-operation"
  | "no-continuing-result";

export type FlowWarning = {
  code: FlowWarningCode;
  /** The operation's or step's key, a part's key, or `correction:{id}`. */
  target: string;
};

const NEEDS_WORK_CENTER = new Set(["Process", "Assembly", "Inspection"]);

/**
 * PURE. What looks unfinished in the method's flow. Advisory only: a method in
 * progress is often incomplete on purpose, so nothing blocks on these.
 */
export function methodFlowWarnings(input: FlowInput): FlowWarning[] {
  const warnings: FlowWarning[] = [];

  const mappedValues = new Map<string, Set<string>>();
  for (const correction of input.corrections)
    for (const trigger of correction.triggers)
      if (trigger.listValue !== null) {
        const set = mappedValues.get(trigger.stepId) ?? new Set();
        set.add(trigger.listValue);
        mappedValues.set(trigger.stepId, set);
      }

  for (const op of input.operations) {
    if (NEEDS_WORK_CENTER.has(op.operationType) && op.workCenterId === null)
      warnings.push({ code: "no-work-center", target: op.key });
    if (
      op.operationType === "Outside Processing" &&
      op.operationSupplierProcessId === null
    )
      warnings.push({ code: "no-supplier-process", target: op.key });
    // A List step that sends only its bad values to a correction is the
    // normal case. Warn only when no value is left to continue the routing.
    // An Inspection step maps one result, its fail, so its pass continues.
    for (const step of op.steps) {
      if (step.type !== "List" || !step.id) continue;
      const mapped = mappedValues.get(step.id);
      if (!mapped || step.listValues.length === 0) continue;
      if (step.listValues.every((value) => mapped.has(value)))
        warnings.push({ code: "no-continuing-result", target: step.key });
    }
  }

  for (const key of input.unassignedParts)
    warnings.push({ code: "part-no-operation", target: key });

  for (const correction of input.corrections) {
    const target = `correction:${correction.id}`;
    if (correction.triggers.length === 0)
      warnings.push({ code: "unreachable-correction", target });
    if (correction.returnTo === "Re-inspect" && correction.maxAttempts === null)
      warnings.push({ code: "unlimited-reinspect", target });
  }

  return warnings;
}

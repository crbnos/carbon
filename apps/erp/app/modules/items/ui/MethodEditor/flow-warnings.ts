// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { FlowInput } from "./flow-input";

export type FlowWarningCode =
  | "unreachable-correction"
  | "unlimited-reinspect"
  | "unlimited-return"
  | "no-return-target"
  | "return-target-not-earlier"
  | "no-work-center"
  | "no-supplier-process"
  | "part-no-operation"
  | "no-continuing-result"
  | "kit-part-listed-twice"
  | "trigger-step-off"
  | "return-target-off";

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
      if (step.type !== "List") continue;
      // An item method's triggers name a step by key; a job's, by id.
      const mapped =
        mappedValues.get(step.key) ??
        (step.id ? mappedValues.get(step.id) : undefined);
      if (!mapped || step.listValues.length === 0) continue;
      if (step.listValues.every((value) => mapped.has(value)))
        warnings.push({ code: "no-continuing-result", target: step.key });
    }
  }

  for (const part of input.unassignedParts)
    warnings.push({ code: "part-no-operation", target: part.key });

  // A kit issues all its parts at its operation, so a line of its own for one
  // of them issues that part a second time. One warning per operation.
  const lines = [
    ...input.operations.flatMap((op) =>
      op.parts.map((part) => ({ part, target: op.key as string }))
    ),
    ...input.unassignedParts.map((part) => ({
      part,
      target: part.key as string
    }))
  ];
  const inKits = new Set(lines.flatMap(({ part }) => part.kitItemIds));
  const twice = new Set(
    lines.flatMap(({ part, target }) =>
      part.kitItemIds.length === 0 && inKits.has(part.itemId) ? [target] : []
    )
  );
  for (const target of twice)
    warnings.push({ code: "kit-part-listed-twice", target });

  const numberOf = new Map(
    input.operations.map((op) => [op.key as string, op.number])
  );
  const numberOfStep = new Map(
    input.operations.flatMap((op) =>
      op.steps.flatMap((step) => [
        [step.key as string, op.number] as const,
        ...(step.id ? [[step.id, op.number] as const] : [])
      ])
    )
  );

  for (const correction of input.corrections) {
    const target = `correction:${correction.id}`;
    if (correction.triggers.length === 0)
      warnings.push({ code: "unreachable-correction", target });
    // An off step is left off the job, so its result never leads here.
    if (correction.triggers.some((t) => input.offStepIds.has(t.stepId)))
      warnings.push({ code: "trigger-step-off", target });
    if (correction.returnTo === "Re-inspect" && correction.maxAttempts === null)
      warnings.push({ code: "unlimited-reinspect", target });
    if (correction.returnTo !== "Earlier Operation") continue;
    if (correction.maxAttempts === null)
      warnings.push({ code: "unlimited-return", target });
    // An off operation is left off the job: there is nothing to go back to.
    if (
      correction.targetOperationKey !== null &&
      input.offOperationKeys.has(correction.targetOperationKey)
    ) {
      warnings.push({ code: "return-target-off", target });
      continue;
    }
    // Unset, deleted on the method, or deleted in this draft.
    const backTo =
      correction.targetOperationKey === null
        ? undefined
        : numberOf.get(correction.targetOperationKey);
    if (backTo === undefined) {
      warnings.push({ code: "no-return-target", target });
      continue;
    }
    // A routing reordered after the correction was set up.
    if (
      correction.triggers.some(
        (trigger) => (numberOfStep.get(trigger.stepId) ?? Infinity) <= backTo
      )
    )
      warnings.push({ code: "return-target-not-earlier", target });
  }

  return warnings;
}

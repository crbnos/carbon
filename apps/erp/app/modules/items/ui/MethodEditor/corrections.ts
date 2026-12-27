// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { inspectionFailedResult } from "~/modules/items/items.models";
import { triggerMisfit } from "~/modules/items/items.utils";
import {
  EMPTY_KEYS,
  groupKey,
  isGone,
  liveTriggers,
  type MethodModel,
  type RowKey,
  rowValues,
  type StepResult,
  type Trigger,
  triggersOf
} from "./state/model";

// What the editor needs to know of corrections beyond the model: the results
// a step can record, the operations a correction may go back to, and names.
// The server decides each rule again on save (`planMethodChange`).

/**
 * PURE. The results a step records that may start a correction: each option
 * of a List step, the fail of an Inspection step, and a Measurement's side
 * it has a limit for. None for any other step.
 */
export function stepResultsOf(
  step: Readonly<Record<string, unknown>>
): StepResult[] {
  if (step.type === "List") {
    const options = Array.isArray(step.listValues) ? step.listValues : [];
    return options
      .filter((value): value is string => typeof value === "string")
      .map((listValue) => ({ listValue, measurementCondition: null }));
  }
  if (step.type === "Inspection")
    return [{ listValue: inspectionFailedResult, measurementCondition: null }];
  if (step.type === "Measurement") {
    const results: StepResult[] = [];
    if (step.minValue != null && step.minValue !== "")
      results.push({ listValue: null, measurementCondition: "Below Minimum" });
    if (step.maxValue != null && step.maxValue !== "")
      results.push({ listValue: null, measurementCondition: "Above Maximum" });
    return results;
  }
  return [];
}

/** PURE. The step no longer records this result: the save drops its trigger. */
export function resultGone(
  result: StepResult,
  step: Readonly<Record<string, unknown>>
): boolean {
  return triggerMisfit(result, step) !== null;
}

/** PURE. A result's key among a step's results. */
export const resultKey = (result: StepResult) =>
  result.listValue ?? result.measurementCondition ?? "";

/**
 * PURE. The routing operations a correction may go back to: those before
 * every operation whose step result starts it, as the server checks
 * (`targetRefusal`). Every operation when nothing starts it yet.
 */
export function earlierOperations(
  m: MethodModel,
  correction: RowKey
): RowKey[] {
  const operations = (
    m.children.get(groupKey(null, "operation")) ?? EMPTY_KEYS
  ).filter((key) => !isGone(m, key));
  let first = operations.length;
  for (const { step } of triggersOf(m, correction)) {
    if (isGone(m, step)) continue;
    const at = operations.indexOf(m.parent.get(step)!);
    if (at >= 0) first = Math.min(first, at);
  }
  return operations.slice(0, first);
}

/**
 * PURE. The operation a correction most likely goes back to when it is first
 * set to: the latest one before the result that starts it. None while nothing
 * starts it: every operation is then allowed, and the last is never one a
 * result can come after.
 */
export function likelyEarlierOperation(
  m: MethodModel,
  correction: RowKey
): RowKey | null {
  const started = triggersOf(m, correction).some(
    ({ step }) => !isGone(m, step)
  );
  return started ? (earlierOperations(m, correction).at(-1) ?? null) : null;
}

/**
 * PURE. The correction a step's recorded result starts, as the shop floor
 * asks the operator: a List option or a Measurement outside its limits that
 * the method sends to a correction. Null when the result continues.
 */
export function correctionStartedBy(
  m: MethodModel,
  step: RowKey,
  record: { value?: string | null; numericValue?: number | null }
): { correction: RowKey; reason: string } | null {
  const row = m.rows.get(step);
  if (!row) return null;
  const v = rowValues(row, m.edits.get(step));
  const number = record.numericValue;
  const below =
    number != null && typeof v.minValue === "number" && number < v.minValue;
  const above =
    number != null && typeof v.maxValue === "number" && number > v.maxValue;
  for (const trigger of liveTriggers(m, step)) {
    const met =
      trigger.listValue !== null
        ? record.value === trigger.listValue
        : trigger.measurementCondition === "Below Minimum"
          ? below
          : trigger.measurementCondition === "Above Maximum"
            ? above
            : false;
    if (met)
      return {
        correction: trigger.correction,
        reason: trigger.listValue ?? trigger.measurementCondition ?? ""
      };
  }
  return null;
}

/** PURE. The live triggers of a correction, each with its step's values, in routing order. */
export function correctionTriggers(
  m: MethodModel,
  correction: RowKey
): { step: RowKey; trigger: Trigger; gone: boolean }[] {
  return triggersOf(m, correction)
    .filter(({ step }) => !isGone(m, step))
    .map(({ step, trigger }) => ({
      step,
      trigger,
      gone: resultGone(trigger, rowValues(m.rows.get(step)!, m.edits.get(step)))
    }));
}

/** PURE. `base`, or `base 2`, `base 3`… : a name no live correction has. The server refuses a second one. */
export function uniqueCorrectionName(m: MethodModel, base: string): string {
  const names = new Set(
    (m.children.get(groupKey(null, "correction")) ?? EMPTY_KEYS)
      .filter((key) => !isGone(m, key))
      .map((key) =>
        String(rowValues(m.rows.get(key)!, m.edits.get(key)).name ?? "").trim()
      )
  );
  if (!names.has(base)) return base;
  for (let n = 2; ; n++) if (!names.has(`${base} ${n}`)) return `${base} ${n}`;
}

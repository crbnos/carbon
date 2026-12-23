// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type MethodDocument,
  workCenterRunsProcess
} from "~/modules/items/items.utils";
import type { FlowInput } from "./flow-input";
import { type FlowWarningCode, methodFlowWarnings } from "./flow-warnings";
import { buildMaterialsList } from "./materials-list";
import {
  EMPTY_KEYS,
  groupKey,
  isGone,
  isOff,
  type MethodModel,
  liveTriggers,
  partsOffOperation,
  type RowKey,
  rowValues
} from "./state/model";

export type MethodWarningCode =
  | FlowWarningCode
  | "kit-parts-unplaced"
  | "correction-no-operations"
  | "part-at-no-step"
  | "part-off-operation"
  | "kit-empty"
  | "made-part-no-method"
  | "measurement-no-limits"
  | "list-no-options"
  | "inspection-no-result"
  | "mentions-missing-part"
  | "work-center-not-process"
  | "inspection-operation-steps"
  | "inspection-operation-no-plan";

/** The processes each active work center runs, by work center id. */
export type WorkCenterProcesses = ReadonlyMap<string, readonly string[]>;

export type MethodWarning = {
  code: MethodWarningCode;
  /** A row key, or `correction:{id}` for a correction. */
  target: string;
  /** How many: the kit parts placed at no step, or the part's quantity. */
  count?: number;
  /** The operation it is on, for grouping; null when it is on none. */
  operation: RowKey | null;
  /** The method cannot be saved until it is fixed. */
  blocks: boolean;
};

/** The warnings that stop a save, in the order the list shows them. */
const BLOCKING = new Set<MethodWarningCode>(["part-off-operation"]);

/**
 * PURE. Everything that looks unfinished in the method: the flow's warnings,
 * and what only the list can see (kit parts placed nowhere, parts no step
 * takes, steps missing what their type needs). Advisory: a method in
 * progress is often incomplete on purpose. Only a blocking warning matches a
 * refusal the save would give, so it shows before the save does.
 */
export function methodWarnings(
  model: MethodModel,
  head: Pick<MethodDocument, "kitContents" | "labels" | "childMethods">,
  flow: FlowInput,
  /** Until the work centers are read, no operation is said to be on the wrong one. */
  workCenters: WorkCenterProcesses = new Map()
): MethodWarning[] {
  const warnings: MethodWarning[] = [];
  const opOf = (key: RowKey): RowKey | null => {
    for (let k: RowKey | null = key; k; k = model.parent.get(k) ?? null)
      if (k.startsWith("operation:")) return k;
    return null;
  };
  const push = (code: MethodWarningCode, target: string, count?: number) =>
    warnings.push({
      code,
      target,
      count,
      operation: target.startsWith("correction:")
        ? null
        : opOf(target as RowKey),
      blocks: BLOCKING.has(code)
    });

  // The model's corrections, drafts included: one no step result leads to.
  const corrections = (
    model.children.get(groupKey(null, "correction")) ?? EMPTY_KEYS
  ).filter((key) => !isGone(model, key));
  const reached = new Set<RowKey>();
  for (const op of model.children.get(groupKey(null, "operation")) ??
    EMPTY_KEYS)
    for (const step of model.children.get(groupKey(op, "step")) ?? EMPTY_KEYS)
      for (const trigger of liveTriggers(model, step))
        reached.add(trigger.correction);

  const operations = (
    model.children.get(groupKey(null, "operation")) ?? EMPTY_KEYS
  ).filter((op) => !isGone(model, op));

  for (const w of methodFlowWarnings(flow)) {
    // The model says which of its corrections are reached, edits included.
    if (
      w.code === "unreachable-correction" &&
      model.rows.has(w.target as RowKey)
    )
      continue;
    // A method with no operations issues its parts as a whole, as a kit's
    // own method does: no part is missing an operation.
    if (w.code === "part-no-operation" && operations.length === 0) continue;
    push(w.code, w.target);
  }
  for (const correction of corrections) {
    if (!reached.has(correction)) push("unreachable-correction", correction);
    // A job refuses to start a correction with nothing to run: one that
    // continues, with no operations of its own.
    const row = model.rows.get(correction);
    const own = model.children.get(groupKey(correction, "operation")) ?? [];
    if (
      row &&
      rowValues(row, model.edits.get(correction)).returnTo === "Continue" &&
      !own.some((op) => !isGone(model, op))
    )
      push("correction-no-operations", correction);
  }

  for (const [material] of partsOffOperation(model))
    push("part-off-operation", material);

  // Parts on the method, kit contents and tools: what a step's text may name.
  const onMethod = new Set<string>();

  for (const group of buildMaterialsList(model, head))
    for (const row of group.rows) {
      onMethod.add(row.itemId);
      if (row.off) continue;
      const values = rowValues(
        model.rows.get(row.key)!,
        model.edits.get(row.key)
      );
      const isKit = values.kit === true;
      if (values.methodType === "Make to Order" && !row.childMethodId)
        push("made-part-no-method", row.key);
      if (isKit) {
        const parts = row.kitParts ?? [];
        for (const part of parts) onMethod.add(part.itemId);
        // An unsaved kit line's parts are read once it is saved: only an item
        // with no method to read them from is surely empty.
        const unsaved = !model.rows.get(row.key)?.id;
        if (
          parts.length === 0 &&
          !(unsaved && head.labels.items[row.itemId]?.makeMethodId)
        )
          push("kit-empty", row.key);
        const unplaced = parts.filter((part) => part.unplaced > 0).length;
        if (unplaced > 0) push("kit-parts-unplaced", row.key, unplaced);
        continue;
      }
      // Only once the operation's steps name parts: a routing whose steps
      // name none is the author's choice, not something missed.
      // A part on no operation of its own is already told so
      // (part-no-operation): the first operation only stands in for one.
      const op = row.consumption.at?.byDefault
        ? null
        : (row.consumption.at?.operationId ?? null);
      if (!op || row.steps.length > 0) continue;
      const steps = model.children.get(groupKey(op, "step")) ?? EMPTY_KEYS;
      // A step naming a kit's part it uses names parts as well.
      const namesParts = steps.some(
        (step) =>
          (model.uses.get(step)?.length ?? 0) > 0 ||
          (model.links.get(step) ?? []).some(
            (link) => link.entity === "materialStep"
          )
      );
      if (namesParts) push("part-at-no-step", row.key);
    }

  for (const op of operations) {
    for (const tool of model.children.get(groupKey(op, "tool")) ?? EMPTY_KEYS) {
      const row = model.rows.get(tool);
      if (row)
        onMethod.add(
          String(rowValues(row, model.edits.get(tool)).toolId ?? "")
        );
    }
  }

  for (const op of operations) {
    const v = rowValues(model.rows.get(op)!, model.edits.get(op));
    if (
      v.operationType !== "Outside Processing" &&
      !workCenterRunsProcess(
        typeof v.workCenterId === "string" ? v.workCenterId : null,
        typeof v.processId === "string" ? v.processId : null,
        (id) => workCenters.get(id)
      )
    )
      push("work-center-not-process", op);
  }

  // An Inspection operation opens an inspection on the shop floor: its
  // inspection plan, never its steps. A step there is not shown, so a result
  // of it starts no correction; with no plan, only an overall result is recorded.
  for (const op of operations) {
    if (isOff(model, op)) continue;
    const v = rowValues(model.rows.get(op)!, model.edits.get(op));
    if (v.operationType !== "Inspection") continue;
    const steps = (
      model.children.get(groupKey(op, "step")) ?? EMPTY_KEYS
    ).filter((step) => !isGone(model, step) && !isOff(model, step)).length;
    if (steps > 0) push("inspection-operation-steps", op, steps);
    if (!v.inspectionDocumentId) push("inspection-operation-no-plan", op);
  }

  // A correction's own operations run on the floor as the routing's do: one
  // with no work center cannot be scheduled. The flow reads only the routing's.
  for (const correction of corrections)
    for (const op of model.children.get(groupKey(correction, "operation")) ??
      EMPTY_KEYS) {
      if (isGone(model, op) || isOff(model, op)) continue;
      const v = rowValues(model.rows.get(op)!, model.edits.get(op));
      if (v.operationType !== "Outside Processing" && !v.workCenterId)
        push("no-work-center", op);
    }

  for (const op of operations) {
    if (isOff(model, op)) continue;
    for (const step of model.children.get(groupKey(op, "step")) ?? EMPTY_KEYS) {
      if (isGone(model, step) || isOff(model, step)) continue;
      const v = rowValues(model.rows.get(step)!, model.edits.get(step));
      if (v.type === "Measurement" && v.minValue == null && v.maxValue == null)
        push("measurement-no-limits", step);
      if (
        v.type === "List" &&
        !(Array.isArray(v.listValues) && v.listValues.length > 0)
      )
        push("list-no-options", step);
      if (v.type === "Inspection" && v.inspectionSpec == null)
        push("inspection-no-result", step);
      const missing = mentionedItemIds(v.description).filter(
        (id) => !onMethod.has(id)
      );
      if (missing.length > 0)
        push("mentions-missing-part", step, missing.length);
    }
  }

  // Blocking first; the rest in the order they were found.
  return warnings.sort((a, b) => Number(b.blocks) - Number(a.blocks));
}

/** The item ids a step's rich text names with @: its `mention` nodes. */
export function mentionedItemIds(description: unknown): string[] {
  let doc = description;
  if (typeof doc === "string") {
    if (!doc.startsWith("{")) return [];
    try {
      doc = JSON.parse(doc);
    } catch {
      return [];
    }
  }
  const ids = new Set<string>();
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const n = node as {
      type?: string;
      attrs?: { id?: unknown };
      content?: unknown[];
    };
    if (n.type === "mention" && typeof n.attrs?.id === "string")
      ids.add(n.attrs.id);
    for (const child of n.content ?? []) walk(child);
  };
  walk(doc);
  return [...ids];
}

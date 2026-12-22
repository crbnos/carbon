// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type MethodFlowCorrection,
  operationGroups
} from "~/modules/items/items.utils";
import type { FlowInput, FlowOperation, FlowStep } from "./flow-input";
import type { RowKey } from "./state/model";

/** Grid units: `MethodFlow` turns them into pixels. */
export type FlowPlace = {
  /** Integer for an operation; +0.5 for a decision point; +0.75 for a join point. */
  column: number;
  /** -1: reject end nodes. 0: the main line. 1 and up: correction and rework lanes. */
  lane: number;
  /** The row inside a column of parallel operations. */
  slot: number;
};

export type FlowNode =
  | ({
      kind: "operation";
      id: string;
      operation: FlowOperation;
      /** The rework run that added it, on a job. */
      rework: string | null;
      /** A saved operation the draft deletes, shown where it was. */
      ghost: boolean;
    } & FlowPlace)
  | ({
      kind: "correction";
      id: string;
      correction: MethodFlowCorrection;
      /** The step results that lead to it, for its hover card. */
      triggers: { stepName: string; label: FlowEdgeLabel }[];
      /**
       * Where a correction that goes back sends the unit, by Op label, and
       * the last operation it runs again; null when it does not go back or
       * its operation is gone.
       */
      back: { to: string; through: string } | null;
    } & FlowPlace)
  | ({
      kind: "decision";
      id: string;
      stepKey: RowKey;
      stepName: string;
      /** The step it decides on, and where each result leads, for its hover card. */
      step: FlowStep;
      results: { label: FlowEdgeLabel; correction: string }[];
    } & FlowPlace)
  | ({ kind: "join"; id: string } & FlowPlace)
  | ({
      kind: "end";
      id: string;
      end: "done" | "scrap-or-issue" | "floor-rework";
    } & FlowPlace)
  | ({
      kind: "lane";
      id: string;
      label: { correction: string } | { rework: string };
    } & FlowPlace);

export type FlowEdgeLabel =
  | { result: "list"; value: string }
  | { result: "below" }
  | { result: "above" }
  | { result: "outside" }
  | { other: true }
  | { reinspect: number | null }
  | { continue: true }
  | { back: { label: string; attempts: number | null } }
  | { attempts: number }
  | { reject: true }
  | { quantity: number };

export type FlowEdge = {
  id: string;
  source: string;
  target: string;
  kind:
    | "main"
    | "result"
    | "other"
    | "return"
    | "exit"
    | "reject"
    | "rework"
    | "use";
  label: FlowEdgeLabel | null;
};

export type MethodFlowLayout = { nodes: FlowNode[]; edges: FlowEdge[] };

const opId = (key: string) => `op:${key}`;

/** Where a correction card stacks in its column, top first. */
const STACK_ORDER: Record<MethodFlowCorrection["returnTo"], number> = {
  "Re-inspect": 0,
  "Earlier Operation": 1,
  Continue: 2
};
const DONE = "end:done";

function triggerLabel(
  trigger: MethodFlowCorrection["triggers"][number]
): FlowEdgeLabel {
  if (trigger.listValue !== null)
    return { result: "list", value: trigger.listValue };
  return trigger.measurementCondition === "Below Minimum"
    ? { result: "below" }
    : { result: "above" };
}

/** One arrow per result and path: several values share it, joined. */
function mergeLabels(labels: FlowEdgeLabel[]): FlowEdgeLabel {
  const values = labels.flatMap((label) =>
    "result" in label && label.result === "list" ? [label.value] : []
  );
  if (values.length > 1) return { result: "list", value: values.join(", ") };
  const measured = new Set(
    labels.flatMap((label) => ("result" in label ? [label.result] : []))
  );
  if (measured.has("below") && measured.has("above"))
    return { result: "outside" };
  return labels[0] ?? { result: "outside" };
}

/**
 * PURE. Where each box of the flow goes and what joins them. The routing runs
 * left to right in columns, one per group of `With Previous` operations; a
 * step whose results map to a correction gets a decision point after its
 * operation, and each correction and each rework run gets a lane below.
 */
export function layoutMethodFlow(input: FlowInput): MethodFlowLayout {
  const nodes: FlowNode[] = [];
  const edges: FlowEdge[] = [];
  const edgeIds = new Set<string>();
  const edge = (e: FlowEdge) => {
    if (edgeIds.has(e.id)) return;
    edgeIds.add(e.id);
    edges.push(e);
  };

  const reworkOperationIds = new Set(
    input.rework.flatMap((run) => run.operationIds)
  );
  const main = input.operations.filter(
    (op) => !(op.id && reworkOperationIds.has(op.id))
  );
  if (main.length === 0) return { nodes, edges };

  const byKey = new Map(main.map((op) => [op.key as string, op]));
  const groups = operationGroups(
    main.map((op) => ({ id: op.key, operationOrder: op.operationOrder }))
  );
  const columnOf = new Map<string, number>();
  const slotOf = new Map<string, number>();
  groups.forEach((group, column) => {
    group.forEach((key, slot) => {
      columnOf.set(key, column);
      slotOf.set(key, slot);
      nodes.push({
        kind: "operation",
        id: opId(key),
        operation: byKey.get(key)!,
        rework: null,
        ghost: false,
        column,
        lane: 0,
        slot
      });
    });
  });
  nodes.push({
    kind: "end",
    id: DONE,
    end: "done",
    column: groups.length,
    lane: 0,
    slot: 0
  });

  // Which corrections each step's results lead to, by the step's key or saved id.
  const triggersOf = new Map<
    string,
    {
      correction: MethodFlowCorrection;
      trigger: MethodFlowCorrection["triggers"][number];
    }[]
  >();
  for (const correction of input.corrections)
    for (const trigger of correction.triggers) {
      const list = triggersOf.get(trigger.stepId);
      const entry = { correction, trigger };
      if (list) list.push(entry);
      else triggersOf.set(trigger.stepId, [entry]);
    }

  // Decision points, chained after their operation. `exitOf` is what the
  // operation's outgoing arrows leave from.
  const exitOf = new Map<string, { id: string; decision: boolean }>();
  const stepsOfCorrection = new Map<
    string,
    { stepKey: RowKey; operationKey: string }[]
  >();
  for (const op of main) {
    let exit = { id: opId(op.key), decision: false };
    for (const step of op.steps) {
      // An item method's triggers name a step by key; a job's, by id.
      const triggers =
        triggersOf.get(step.key) ??
        (step.id ? triggersOf.get(step.id) : undefined);
      if (!triggers) continue;
      const id = `decision:${step.key}`;
      nodes.push({
        kind: "decision",
        id,
        stepKey: step.key,
        stepName: step.name,
        step,
        results: triggers.map(({ correction, trigger }) => ({
          label: triggerLabel(trigger),
          correction: correction.name
        })),
        column: columnOf.get(op.key)! + 0.5,
        lane: 0,
        slot: slotOf.get(op.key)!
      });
      edge({
        id: `${exit.decision ? "other" : "main"}:${exit.id}:${id}`,
        source: exit.id,
        target: id,
        kind: exit.decision ? "other" : "main",
        label: exit.decision ? { other: true } : null
      });
      exit = { id, decision: true };
      for (const { correction } of triggers) {
        const list = stepsOfCorrection.get(correction.id) ?? [];
        if (!list.some((s) => s.stepKey === step.key))
          list.push({ stepKey: step.key, operationKey: op.key });
        stepsOfCorrection.set(correction.id, list);
      }
    }
    exitOf.set(op.key, exit);
  }

  // Joins one column's exits to the next column's entries, through a join
  // point when either side has more than one.
  const link = (
    sources: { id: string; decision: boolean }[],
    targets: string[],
    joinId: string,
    joinColumn: number,
    lane: number
  ) => {
    const out = (source: { id: string; decision: boolean }, target: string) =>
      edge({
        id: `${source.decision ? "other" : "main"}:${source.id}:${target}`,
        source: source.id,
        target,
        kind: source.decision ? "other" : "main",
        label: source.decision ? { other: true } : null
      });
    if (sources.length > 1 || targets.length > 1) {
      nodes.push({
        kind: "join",
        id: joinId,
        column: joinColumn,
        lane,
        slot: 0
      });
      for (const source of sources) out(source, joinId);
      for (const target of targets)
        edge({
          id: `main:${joinId}:${target}`,
          source: joinId,
          target,
          kind: "main",
          label: null
        });
    } else if (sources[0] && targets[0]) out(sources[0], targets[0]);
  };

  groups.forEach((group, g) => {
    const next = groups[g + 1];
    link(
      group.map((key) => exitOf.get(key)!),
      next ? next.map(opId) : [DONE],
      `join:main:${g}`,
      g + 0.75,
      0
    );
  });

  // A kit's parts go from the box that issues the kit to each box that uses
  // them: one line per pair of boxes, whichever parts it carries.
  for (const op of main)
    for (const part of op.parts)
      for (const target of part.usedAt)
        if (target !== op.key && byKey.has(target))
          edge({
            id: `use:${op.key}:${target}`,
            source: opId(op.key),
            target: opId(target),
            kind: "use",
            label: null
          });

  // The entry of the column after an operation's: where Continue goes.
  const entryAfter = (operationKey: string) => {
    const next = groups[columnOf.get(operationKey)! + 1];
    return next ? opId(next[0]!) : DONE;
  };

  // Each correction is one card under the operation whose result leads to it,
  // its operations listed inside. One box per path keeps every path's arrows
  // apart: the decision drops straight down beside the card, the card returns
  // straight up into the operation. Corrections no result leads to come last.
  // In a column, Re-inspect cards stack first and Continue cards last: a
  // return up the left edge passes no card that goes back, and a Continue
  // line runs right under its card with no decision arrow below it to cross.
  const placed = input.corrections
    .map((correction) => {
      const steps = stepsOfCorrection.get(correction.id) ?? [];
      const columns = steps.map((s) => columnOf.get(s.operationKey)!);
      return {
        correction,
        steps,
        column: columns.length > 0 ? Math.min(...columns) : groups.length
      };
    })
    .toSorted(
      (a, b) =>
        Number(a.steps.length === 0) - Number(b.steps.length === 0) ||
        a.column - b.column ||
        STACK_ORDER[a.correction.returnTo] -
          STACK_ORDER[b.correction.returnTo] ||
        a.correction.name.localeCompare(b.correction.name)
    );

  const stepOf = new Map(
    main.flatMap((op) => op.steps.map((step) => [step.key, step] as const))
  );
  let lane = 0;
  for (const { correction, steps, column } of placed) {
    lane += 1;
    const id = `correction:${correction.id}`;
    const results = steps.map(({ stepKey, operationKey }) => {
      const step = stepOf.get(stepKey)!;
      const label = mergeLabels(
        (triggersOf.get(step.id!) ?? [])
          .filter((t) => t.correction.id === correction.id)
          .map((t) => triggerLabel(t.trigger))
      );
      return { stepKey, operationKey, stepName: step.name, label };
    });
    // Back to an earlier operation: the unit runs it and every operation
    // after it again, through the last that leads here.
    const backTo =
      correction.returnTo === "Earlier Operation" &&
      correction.targetOperationKey !== null
        ? byKey.get(correction.targetOperationKey)
        : undefined;
    // The last operation that leads here, by its place.
    const through = results
      .map((r) => byKey.get(r.operationKey)!)
      .reduce<FlowOperation | null>(
        (last, op) => (last && last.number >= op.number ? last : op),
        null
      );
    nodes.push({
      kind: "correction",
      id,
      correction,
      triggers: results.map(({ stepName, label }) => ({ stepName, label })),
      back:
        backTo && through && through.number > 0
          ? { to: backTo.label, through: through.label }
          : null,
      column,
      lane,
      slot: 0
    });

    for (const { stepKey, operationKey, label } of results) {
      edge({
        id: `result:${stepKey}:${correction.id}`,
        source: `decision:${stepKey}`,
        target: id,
        kind: "result",
        label
      });
      // Past the limit the unit leaves the loop: up, away from the rework below.
      if (correction.maxAttempts !== null) {
        const endId = `end:scrap:${stepKey}`;
        if (!nodes.some((n) => n.id === endId))
          nodes.push({
            kind: "end",
            id: endId,
            end: "scrap-or-issue",
            column: columnOf.get(operationKey)! + 0.5,
            lane: -1,
            slot: 0
          });
        edge({
          id: `exit:${stepKey}`,
          source: `decision:${stepKey}`,
          target: endId,
          kind: "exit",
          label: { attempts: correction.maxAttempts }
        });
      }
    }

    if (correction.returnTo === "Earlier Operation") {
      // One arrow, whichever operations lead here. With no operation to go
      // back to it has none: a warning says so.
      if (backTo && results.length > 0)
        edge({
          id: `return:${correction.id}:${opId(backTo.key)}`,
          source: id,
          target: opId(backTo.key),
          kind: "return",
          label: {
            back: { label: backTo.label, attempts: correction.maxAttempts }
          }
        });
      continue;
    }

    for (const operationKey of new Set(results.map((r) => r.operationKey))) {
      const target =
        correction.returnTo === "Re-inspect"
          ? opId(operationKey)
          : entryAfter(operationKey);
      edge({
        id: `return:${correction.id}:${target}`,
        source: id,
        target,
        kind: "return",
        label:
          correction.returnTo === "Re-inspect"
            ? { reinspect: correction.maxAttempts }
            : { continue: true }
      });
    }
  }

  // An inspection can reject units into rework or scrap the floor chooses.
  for (const op of main) {
    if (op.operationType !== "Inspection") continue;
    const endId = `end:reject:${op.key}`;
    nodes.push({
      kind: "end",
      id: endId,
      end: "floor-rework",
      column: columnOf.get(op.key)!,
      lane: -1,
      slot: slotOf.get(op.key)!
    });
    edge({
      id: `reject:${op.key}`,
      source: opId(op.key),
      target: endId,
      kind: "reject",
      label: { reject: true }
    });
  }

  // Rework a job ran: its operations in a lane from the operation that
  // triggered it.
  const byId = new Map(
    input.operations.flatMap((op) => (op.id ? [[op.id, op] as const] : []))
  );
  const correctionNames = new Map(
    input.corrections.map((correction) => [correction.id, correction.name])
  );
  for (const run of input.rework) {
    lane += 1;
    const trigger = byId.get(run.triggeredAtOperationId);
    const column = trigger ? (columnOf.get(trigger.key) ?? 0) : 0;
    const name = run.correctionId
      ? correctionNames.get(run.correctionId)
      : undefined;
    nodes.push({
      kind: "lane",
      id: `lane:rework:${run.id}`,
      label: name ? { correction: name } : { rework: run.reason },
      column,
      lane,
      slot: 0
    });
    const operations = run.operationIds.flatMap((id) => {
      const op = byId.get(id);
      return op ? [op] : [];
    });
    const ordered = input.operations.filter((op) => operations.includes(op));
    ordered.forEach((op, i) => {
      nodes.push({
        kind: "operation",
        id: opId(op.key),
        operation: op,
        rework: run.id,
        ghost: false,
        column: column + i,
        lane,
        slot: 0
      });
      const previous = ordered[i - 1];
      if (previous)
        edge({
          id: `main:${opId(previous.key)}:${opId(op.key)}`,
          source: opId(previous.key),
          target: opId(op.key),
          kind: "main",
          label: null
        });
    });
    if (trigger && ordered[0])
      edge({
        id: `rework:${run.id}`,
        source: opId(trigger.key),
        target: opId(ordered[0].key),
        kind: "rework",
        label: { quantity: run.quantity }
      });
  }

  // A deleted operation shows where it was: beside the operation before it.
  const usedSlots = new Map<number, number>();
  for (const [key, column] of columnOf)
    usedSlots.set(
      column,
      Math.max(usedSlots.get(column) ?? 0, slotOf.get(key)! + 1)
    );
  for (const ghost of input.deleted) {
    let column = 0;
    let best = -Infinity;
    for (const op of main)
      if (op.number < ghost.number && op.number > best) {
        best = op.number;
        column = columnOf.get(op.key)!;
      }
    const slot = usedSlots.get(column) ?? 0;
    usedSlots.set(column, slot + 1);
    nodes.push({
      kind: "operation",
      id: `ghost:${ghost.key}`,
      operation: ghost,
      rework: null,
      ghost: true,
      column,
      lane: 0,
      slot
    });
  }

  return { nodes, edges };
}

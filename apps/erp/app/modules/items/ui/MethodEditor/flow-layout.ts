// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type MethodFlowCorrection, operationGroups } from "../../items.utils";
import type { FlowInput, FlowOperation } from "./flow-input";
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
      kind: "correction-operation";
      id: string;
      correctionId: string;
      operation: MethodFlowCorrection["operations"][number];
    } & FlowPlace)
  | ({
      kind: "decision";
      id: string;
      stepKey: RowKey;
      stepName: string;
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
  | { other: true }
  | { reinspect: number | null }
  | { continue: true }
  | { attempts: number }
  | { reject: true }
  | { quantity: number };

export type FlowEdge = {
  id: string;
  source: string;
  target: string;
  kind: "main" | "result" | "other" | "return" | "exit" | "reject" | "rework";
  label: FlowEdgeLabel | null;
};

export type MethodFlowLayout = { nodes: FlowNode[]; edges: FlowEdge[] };

const opId = (key: string) => `op:${key}`;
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

  // Which corrections each saved step's results lead to.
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
      const triggers = step.id ? triggersOf.get(step.id) : undefined;
      if (!triggers) continue;
      const id = `decision:${step.key}`;
      nodes.push({
        kind: "decision",
        id,
        stepKey: step.key,
        stepName: step.name,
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

  // The entry of the column after an operation's: where Continue goes.
  const entryAfter = (operationKey: string) => {
    const next = groups[columnOf.get(operationKey)! + 1];
    return next ? opId(next[0]!) : DONE;
  };

  // Correction lanes: triggered ones by where they start, then by name;
  // corrections no result leads to come last.
  const lanes = input.corrections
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
        a.correction.name.localeCompare(b.correction.name)
    );

  let lane = 0;
  for (const { correction, steps, column } of lanes) {
    lane += 1;
    const laneId = `lane:${correction.id}`;
    nodes.push({
      kind: "lane",
      id: laneId,
      label: { correction: correction.name },
      column,
      lane,
      slot: 0
    });
    const operations = correction.operations.toSorted(
      (a, b) => a.order - b.order
    );
    const byOperationKey = new Map(operations.map((op) => [op.key, op]));
    const correctionGroups = operationGroups(
      operations.map((op) => ({
        id: op.key,
        operationOrder: op.operationOrder
      }))
    );
    const nodeId = (key: string) => `cop:${correction.id}:${key}`;
    correctionGroups.forEach((group, k) => {
      group.forEach((key, slot) => {
        nodes.push({
          kind: "correction-operation",
          id: nodeId(key),
          correctionId: correction.id,
          operation: byOperationKey.get(key)!,
          column: column + k,
          lane,
          slot
        });
      });
    });
    correctionGroups.forEach((group, k) => {
      const next = correctionGroups[k + 1];
      if (!next) return;
      link(
        group.map((key) => ({ id: nodeId(key), decision: false })),
        next.map(nodeId),
        `join:${correction.id}:${k}`,
        column + k + 0.75,
        lane
      );
    });
    if (steps.length === 0) continue;

    const entries = correctionGroups[0]?.map(nodeId) ?? [laneId];
    const exits = correctionGroups.at(-1)?.map(nodeId) ?? [laneId];
    for (const { stepKey } of steps) {
      const decision = `decision:${stepKey}`;
      const step = main
        .flatMap((op) => op.steps)
        .find((s) => s.key === stepKey)!;
      for (const { trigger } of (triggersOf.get(step.id!) ?? []).filter(
        (t) => t.correction.id === correction.id
      )) {
        const label = triggerLabel(trigger);
        const value =
          "value" in label ? label.value : (label as { result: string }).result;
        for (const target of entries)
          edge({
            id: `result:${stepKey}:${correction.id}:${value}:${target}`,
            source: decision,
            target,
            kind: "result",
            label
          });
      }
    }

    const triggering = [...new Set(steps.map((s) => s.operationKey))];
    for (const source of exits)
      for (const operationKey of triggering) {
        const target =
          correction.returnTo === "Re-inspect"
            ? opId(operationKey)
            : entryAfter(operationKey);
        edge({
          id: `return:${correction.id}:${source}:${target}`,
          source,
          target,
          kind: "return",
          label:
            correction.returnTo === "Re-inspect"
              ? { reinspect: correction.maxAttempts }
              : { continue: true }
        });
      }

    if (correction.maxAttempts !== null) {
      const endId = `end:scrap:${correction.id}`;
      nodes.push({
        kind: "end",
        id: endId,
        end: "scrap-or-issue",
        column: column + Math.max(correctionGroups.length, 1),
        lane,
        slot: 0
      });
      for (const { stepKey } of steps)
        edge({
          id: `exit:${stepKey}:${correction.id}`,
          source: `decision:${stepKey}`,
          target: endId,
          kind: "exit",
          label: { attempts: correction.maxAttempts }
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

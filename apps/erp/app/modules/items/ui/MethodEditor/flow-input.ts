// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import {
  type MaterialConsumption,
  materialConsumption
} from "@carbon/lib/production/consumption";
import {
  type MethodDocument,
  type MethodFlowCorrection,
  type MethodReworkRun,
  triggerMisfit
} from "~/modules/items/items.utils";
import { storageUnitIdsOf } from "./materials-list";
import {
  EMPTY_KEYS,
  groupKey,
  isGone,
  levelLineage,
  liveTriggers,
  type MethodModel,
  type ModelEntity,
  operationLabels,
  operationNumbers,
  savedOperationLabel,
  savedOperationNumber,
  type RowChange,
  type RowKey,
  rowChange,
  rowValues
} from "./state/model";

export type FlowStep = {
  key: RowKey;
  id: string | null;
  name: string;
  type: Database["public"]["Enums"]["procedureStepType"];
  listValues: string[];
  /** A Measurement step's limits, for the decision's hover card. */
  minValue: number | null;
  maxValue: number | null;
  unitOfMeasureCode: string | null;
};

export type FlowPart = {
  key: RowKey;
  itemId: string;
  quantity: number;
  methodType: string;
  /** The Make part's own make-method level, when it has one. */
  childMethodId: string | null;
  /** A saved kit line's parts, by item id; empty for any other line. */
  kitItemIds: string[];
  /** How and where the floor consumes it. */
  consumption: MaterialConsumption;
  /** The operations whose steps hold a point of use of a kit line's parts; empty for any other line. */
  usedAt: RowKey[];
};

export type FlowOperation = {
  key: RowKey;
  /** null for an operation the editor created. */
  id: string | null;
  number: number;
  /** What the operation shows: "8", or "8a" when it runs with others (`operationLabels`). */
  label: string;
  operationOrder: "After Previous" | "With Previous";
  operationType: Database["public"]["Enums"]["operationType"];
  description: string;
  processId: string | null;
  workCenterId: string | null;
  operationSupplierProcessId: string | null;
  procedureId: string | null;
  steps: FlowStep[];
  parameterCount: number;
  toolCount: number;
  parts: FlowPart[];
  change: RowChange;
};

export type FlowInput = {
  operations: FlowOperation[];
  /** Parts with no operation, for the `part-no-operation` warning. */
  unassignedParts: FlowPart[];
  corrections: MethodFlowCorrection[];
  rework: MethodReworkRun[];
  /** Saved operations the draft deletes, with their saved number. */
  deleted: FlowOperation[];
  /** Operations that are off, by key. They and their steps are left out of `operations`, as on a job. */
  offOperationKeys: ReadonlySet<string>;
  /** Saved steps that are off, themselves or by their operation, by id. */
  offStepIds: ReadonlySet<string>;
};

const text = (value: unknown) => (value == null ? "" : String(value));
const numberOrNull = (value: unknown) =>
  value == null || value === "" || Number.isNaN(Number(value))
    ? null
    : Number(value);
const idOrNull = (value: unknown) =>
  typeof value === "string" && value !== "" ? value : null;
/** A make method holds a bin per location; a job or quote line holds one. */
/**
 * PURE. The method as the flow draws it, from the editor's model: the
 * operations in order with the user's edits laid over the saved values. An
 * item method's corrections are the model's (`modelCorrections`), drafts
 * included; a job's are the document's, with its rework, which the editor
 * does not change.
 */
export function flowInputOf(
  model: MethodModel,
  head: Pick<
    MethodDocument,
    "corrections" | "rework" | "childMethods" | "kitContents" | "labels"
  >
): FlowInput {
  const values = (key: RowKey) =>
    rowValues(model.rows.get(key)!, model.edits.get(key));
  const childrenOf = (
    parent: RowKey | null,
    entity: "step" | "tool" | "parameter" | "material"
  ) => model.children.get(groupKey(parent, entity)) ?? EMPTY_KEYS;
  const numbers = operationNumbers(model);
  const labels = operationLabels(model);
  // Off rows are left off jobs and quotes, so the flow leaves them out too.
  // An off operation keeps its number: the others' numbers do not shift.
  const isOn = (key: RowKey) => values(key).active !== false;
  const allOperations =
    model.children.get(groupKey(null, "operation")) ?? EMPTY_KEYS;
  // A line with no operation is consumed at the first operation the floor runs.
  const firstOperation = allOperations.find(isOn) ?? null;

  // The operations that use each kit line's parts, by the kit line's key.
  const usedAt = new Map<RowKey, Set<RowKey>>();
  for (const opKey of allOperations.filter(isOn))
    for (const stepKey of childrenOf(opKey, "step").filter(isOn))
      for (const { kit } of model.uses.get(stepKey) ?? []) {
        const ops = usedAt.get(kit);
        if (ops) ops.add(opKey);
        else usedAt.set(kit, new Set([opKey]));
      }

  const part = (key: RowKey, operation: RowKey | null): FlowPart => {
    const v = values(key);
    const id = model.rows.get(key)?.id ?? null;
    const itemId = text(v.itemId);
    return {
      key,
      itemId,
      quantity: Number(v.quantity ?? 0),
      methodType: text(v.methodType),
      childMethodId:
        idOrNull(v.materialMakeMethodId) ??
        (id ? (head.childMethods[id] ?? null) : null) ??
        // A line not saved as Make to Order yet links the item's method when it is.
        (v.methodType === "Make to Order"
          ? (head.labels.items[itemId]?.makeMethodId ?? null)
          : null),
      kitItemIds: id ? [...(head.kitContents.get(id)?.keys() ?? [])] : [],
      consumption: materialConsumption(
        {
          itemType: text(v.itemType),
          methodType: text(v.methodType),
          itemTrackingType: head.labels.items[itemId]?.itemTrackingType ?? null,
          kit: !!v.kit,
          storageUnitIds: storageUnitIdsOf(v),
          operationId: operation
        },
        firstOperation
      ),
      usedAt: [...(usedAt.get(key) ?? [])]
    };
  };

  const operationOf = (
    key: RowKey,
    number: number,
    label: string
  ): FlowOperation => {
    const v = values(key);
    return {
      key,
      id: model.rows.get(key)?.id ?? null,
      number,
      label,
      operationOrder:
        v.operationOrder === "With Previous"
          ? "With Previous"
          : "After Previous",
      operationType: (v.operationType ??
        "Process") as FlowOperation["operationType"],
      description: text(v.description),
      processId: idOrNull(v.processId),
      workCenterId: idOrNull(v.workCenterId),
      operationSupplierProcessId: idOrNull(v.operationSupplierProcessId),
      procedureId: idOrNull(v.procedureId),
      steps: childrenOf(key, "step")
        .filter(isOn)
        .map((stepKey) => {
          const s = values(stepKey);
          return {
            key: stepKey,
            id: model.rows.get(stepKey)?.id ?? null,
            name: text(s.name),
            type: (s.type ?? "Task") as FlowStep["type"],
            listValues: Array.isArray(s.listValues)
              ? s.listValues.map((value) => String(value))
              : [],
            minValue: numberOrNull(s.minValue),
            maxValue: numberOrNull(s.maxValue),
            unitOfMeasureCode: idOrNull(s.unitOfMeasureCode)
          };
        }),
      parameterCount: childrenOf(key, "parameter").length,
      toolCount: childrenOf(key, "tool").length,
      parts: childrenOf(key, "material").map((p) => part(p, key)),
      change: rowChange(model, key)
    };
  };

  const operations = allOperations
    .filter(isOn)
    .map((key) =>
      operationOf(key, numbers.get(key) ?? 0, labels.get(key) ?? "")
    );
  const offOperationKeys = new Set<string>(
    allOperations.filter((key) => !isOn(key))
  );
  const offStepIds = new Set<string>();
  for (const opKey of allOperations)
    for (const stepKey of childrenOf(opKey, "step")) {
      const id = model.rows.get(stepKey)?.id;
      if (id && (offOperationKeys.has(opKey) || !isOn(stepKey)))
        offStepIds.add(id);
    }

  // A deleted row leaves its list, but its own children stay.
  const deleted = [...model.deleted]
    .filter(
      (key) =>
        key.startsWith("operation:") &&
        model.rows.get(key)?.id &&
        model.rows.get(key)?.level === null
    )
    .map((key) =>
      operationOf(
        key,
        savedOperationNumber(model, key) ?? 0,
        savedOperationLabel(model, key) ?? ""
      )
    )
    .toSorted((a, b) => a.number - b.number);

  // A correction names the operation it goes back to by id; the flow by key.
  // One the draft deletes keeps its key, so the flow can tell it is gone.
  // One that is off keeps its key too, so the flow can tell it is off.
  // The step it starts at is one the flow draws, or none.
  const keyOfId = new Map<string, string>([
    ...[...operations, ...deleted].flatMap((op) =>
      op.id ? [[op.id, op.key as string] as const] : []
    ),
    ...[...offOperationKeys].flatMap((key) => {
      const id = model.rows.get(key as RowKey)?.id;
      return id ? [[id, key] as const] : [];
    })
  ]);
  const stepKeyOfId = new Map<string, string>(
    operations.flatMap((op) =>
      op.steps.flatMap((step) =>
        step.id ? [[step.id, step.key] as const] : []
      )
    )
  );
  if (model.root.type === "make") {
    // A trigger names its step by key, so the keys of steps that are off are listed too.
    for (const opKey of allOperations)
      for (const stepKey of childrenOf(opKey, "step"))
        if (offOperationKeys.has(opKey) || !isOn(stepKey))
          offStepIds.add(stepKey);
  }
  const corrections =
    model.root.type === "make"
      ? modelCorrections(model)
      : head.corrections.map((correction) => ({
          ...correction,
          targetOperationKey: correction.targetOperationKey
            ? (keyOfId.get(correction.targetOperationKey) ?? null)
            : null,
          targetStepKey: correction.targetStepKey
            ? (stepKeyOfId.get(correction.targetStepKey) ?? null)
            : null
        }));

  return {
    operations,
    unassignedParts: childrenOf(null, "material").map((p) => part(p, null)),
    corrections,
    rework: head.rework,
    deleted,
    offOperationKeys,
    offStepIds
  };
}

/**
 * PURE. An item method's corrections as the flow draws them, from the model:
 * new ones included, deleted ones left out, the user's edits laid over. Each
 * is named by its key's id (`correction:{id}` is its row), its operations and
 * a trigger's step by their keys, and the operation it goes back to by the
 * routing operation's key. A trigger its step can no longer produce is left
 * out: the save drops it.
 */
export function modelCorrections(model: MethodModel): MethodFlowCorrection[] {
  const values = (key: RowKey) =>
    rowValues(model.rows.get(key)!, model.edits.get(key));
  const childrenOf = (parent: RowKey | null, entity: ModelEntity) =>
    model.children.get(groupKey(parent, entity)) ?? EMPTY_KEYS;
  const corrections = childrenOf(null, "correction").filter(
    (key) => !isGone(model, key)
  );
  const triggers = new Map<RowKey, MethodFlowCorrection["triggers"]>();
  for (const opKey of childrenOf(null, "operation"))
    for (const stepKey of childrenOf(opKey, "step")) {
      const step = values(stepKey);
      for (const trigger of liveTriggers(model, stepKey)) {
        if (triggerMisfit(trigger, step)) continue;
        const list = triggers.get(trigger.correction) ?? [];
        list.push({
          stepId: stepKey,
          listValue: trigger.listValue,
          measurementCondition: trigger.measurementCondition
        });
        triggers.set(trigger.correction, list);
      }
    }
  return corrections.map((key) => {
    const v = values(key);
    const target = idOrNull(v.targetOperation) as RowKey | null;
    const operations = childrenOf(key, "operation");
    return {
      id: levelLineage(key),
      name: text(v.name),
      returnTo: (v.returnTo ??
        "Re-inspect") as MethodFlowCorrection["returnTo"],
      targetOperationKey: target,
      targetStepKey: idOrNull(v.targetStep),
      maxAttempts: numberOrNull(v.maxAttempts),
      operations: operations.map((opKey, i) => {
        const o = values(opKey);
        return {
          key: opKey,
          order: i + 1,
          operationOrder:
            o.operationOrder === "With Previous"
              ? "With Previous"
              : "After Previous",
          operationType: (o.operationType ??
            "Process") as FlowOperation["operationType"],
          description: idOrNull(o.description),
          processId: idOrNull(o.processId),
          workCenterId: idOrNull(o.workCenterId),
          operationSupplierProcessId: idOrNull(o.operationSupplierProcessId),
          steps: childrenOf(opKey, "step").map((stepKey) => {
            const st = values(stepKey);
            return {
              name: text(st.name),
              type: (st.type ?? "Task") as FlowStep["type"]
            };
          }),
          toolCount: childrenOf(opKey, "tool").length
        };
      }),
      materials: [
        ...childrenOf(key, "material").map((m) => ({ m, op: null })),
        ...operations.flatMap((opKey) =>
          childrenOf(opKey, "material").map((m) => ({ m, op: opKey }))
        )
      ].map(({ m, op }) => {
        const mv = values(m);
        return {
          itemId: text(mv.itemId),
          quantity: Number(mv.quantity ?? 0),
          operationKey: op
        };
      }),
      triggers: triggers.get(key) ?? []
    };
  });
}

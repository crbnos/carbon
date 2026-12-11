// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import type {
  MethodDocument,
  MethodFlowCorrection,
  MethodReworkRun
} from "../../items.utils";
import {
  EMPTY_KEYS,
  groupKey,
  type MethodModel,
  operationNumbers,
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
};

export type FlowPart = {
  key: RowKey;
  itemId: string;
  quantity: number;
  methodType: string;
  /** The Make part's own make-method level, when it has one. */
  childMethodId: string | null;
};

export type FlowOperation = {
  key: RowKey;
  /** null for an operation the editor created. */
  id: string | null;
  number: number;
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
  unassignedParts: RowKey[];
  corrections: MethodFlowCorrection[];
  rework: MethodReworkRun[];
  /** Saved operations the draft deletes, with their saved number. */
  deleted: FlowOperation[];
};

const text = (value: unknown) => (value == null ? "" : String(value));
const idOrNull = (value: unknown) =>
  typeof value === "string" && value !== "" ? value : null;

/**
 * PURE. The method as the flow draws it, from the editor's model: the
 * operations in order with the user's edits laid over the saved values, and
 * the document's corrections and rework, which the editor does not change.
 */
export function flowInputOf(
  model: MethodModel,
  head: Pick<MethodDocument, "corrections" | "rework" | "childMethods">
): FlowInput {
  const values = (key: RowKey) =>
    rowValues(model.rows.get(key)!, model.edits.get(key));
  const childrenOf = (
    parent: RowKey | null,
    entity: "step" | "tool" | "parameter" | "material"
  ) => model.children.get(groupKey(parent, entity)) ?? EMPTY_KEYS;
  const numbers = operationNumbers(model);

  const part = (key: RowKey): FlowPart => {
    const v = values(key);
    const id = model.rows.get(key)?.id ?? null;
    return {
      key,
      itemId: text(v.itemId),
      quantity: Number(v.quantity ?? 0),
      methodType: text(v.methodType),
      childMethodId:
        idOrNull(v.materialMakeMethodId) ??
        (id ? (head.childMethods[id] ?? null) : null)
    };
  };

  const operationOf = (key: RowKey, number: number): FlowOperation => {
    const v = values(key);
    return {
      key,
      id: model.rows.get(key)?.id ?? null,
      number,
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
      steps: childrenOf(key, "step").map((stepKey) => {
        const s = values(stepKey);
        return {
          key: stepKey,
          id: model.rows.get(stepKey)?.id ?? null,
          name: text(s.name),
          type: (s.type ?? "Task") as FlowStep["type"],
          listValues: Array.isArray(s.listValues)
            ? s.listValues.map((value) => String(value))
            : []
        };
      }),
      parameterCount: childrenOf(key, "parameter").length,
      toolCount: childrenOf(key, "tool").length,
      parts: childrenOf(key, "material").map(part),
      change: rowChange(model, key)
    };
  };

  const operations = (
    model.children.get(groupKey(null, "operation")) ?? EMPTY_KEYS
  ).map((key) => operationOf(key, numbers.get(key) ?? 0));

  // A deleted row leaves its list, but its own children stay.
  const deleted = [...model.deleted]
    .filter((key) => key.startsWith("operation:") && model.rows.get(key)?.id)
    .map((key) => operationOf(key, Number(model.rows.get(key)!.data.order)))
    .toSorted((a, b) => a.number - b.number);

  return {
    operations,
    unassignedParts: [...childrenOf(null, "material")],
    corrections: head.corrections,
    rework: head.rework,
    deleted
  };
}

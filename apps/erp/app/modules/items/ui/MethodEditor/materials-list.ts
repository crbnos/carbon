// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { round } from "@carbon/database/precision";
import {
  type MaterialConsumption,
  materialConsumption
} from "@carbon/lib/production/consumption";
import type {
  MethodDocument,
  MethodRecorded
} from "~/modules/items/items.utils";
import { stepNumber } from "./corrections";
import {
  correctionNumbers,
  EMPTY_KEYS,
  groupKey,
  isGone,
  isOff,
  type MethodModel,
  operationLabel,
  type RowKey,
  rowValues
} from "./state/model";

/** A step linked to a line, with its share: null for the line's whole quantity. */
export type MaterialStepUse = {
  step: RowKey;
  /** Its number on the shop floor; null when the step is hidden there. */
  number: number | null;
  quantity: number | null;
};

/** A point of use of a kit part: the step that uses it and that step's operation. */
export type KitPartUse = {
  step: RowKey;
  operation: RowKey | null;
  quantity: number;
};

export type KitPart = {
  itemId: string;
  perKit: number;
  uses: KitPartUse[];
  /** Issued with the kit and used at no step: the quantity per kit less its uses, never below 0. */
  unplaced: number;
};

/** A job line's issue so far. */
export type MaterialIssued = {
  quantity: number;
  /** The line's estimated quantity; null when it has none. */
  required: number | null;
  /** The lots and serials still consumed into the line. */
  tracked: { readableId: string; quantity: number }[];
};

/** A consumption whose operation is the editor's row key, as the line and the first operation it is given are. */
export type RowConsumption = Omit<MaterialConsumption, "at"> & {
  at: { operationId: RowKey; byDefault: boolean } | null;
};

export type MaterialRow = {
  key: RowKey;
  itemId: string;
  quantity: number;
  unit: string | null;
  consumption: RowConsumption;
  /** In step order. */
  steps: MaterialStepUse[];
  /** Null unless the line is a kit. */
  kitParts: KitPart[] | null;
  /** A Make to Order line's own make method, whose flow it opens; null otherwise. */
  childMethodId: string | null;
  /** Null unless the method is a job's. */
  issued: MaterialIssued | null;
  /** Under an operation that is off: kept on the method, left off its jobs. */
  off: boolean;
};

export type MaterialGroup = {
  /** Null only when the method has no operations. */
  operation: RowKey | null;
  /** "1", "1a": as `operationLabels` gives it. */
  label: string | null;
  name: string | null;
  rows: MaterialRow[];
};

const text = (value: unknown) => (value == null ? "" : String(value));

/** A make method holds a bin per location; a job or quote line holds one. */
export function storageUnitIdsOf(
  v: Readonly<Record<string, unknown>>
): string[] {
  const many = v.storageUnitIds;
  if (Array.isArray(many)) return many.map(String);
  if (many && typeof many === "object")
    return Object.values(many).filter(Boolean).map(String);
  return v.storageUnitId ? [String(v.storageUnitId)] : [];
}

/**
 * PURE. The method's part lines grouped by the operation that consumes them,
 * in routing order, as the editor holds them now. A line with no operation
 * joins the group of the first operation that is on, after its own lines,
 * because the floor consumes it there (`consumption.at.byDefault`). A group
 * is listed only when it holds a line or a kit part's point of use: an
 * operation that consumes nothing has nothing to show. Deleted rows are left
 * out; lines under an operation that is off stay, marked `off`. `level` is
 * a correction whose own parts to list instead of the routing's.
 */
export function buildMaterialsList(
  model: MethodModel,
  head: Pick<MethodDocument, "kitContents" | "labels" | "childMethods">,
  recorded?: MethodRecorded,
  level: RowKey | null = null
): MaterialGroup[] {
  const values = (key: RowKey) =>
    rowValues(model.rows.get(key)!, model.edits.get(key));
  const opKeys = model.children.get(groupKey(level, "operation")) ?? EMPTY_KEYS;
  const firstOperation =
    opKeys.find((key) => !isOff(model, key)) ?? opKeys[0] ?? null;

  // The steps linked to each line, and each kit line's points of use.
  const stepsOf = new Map<RowKey, MaterialStepUse[]>();
  const usesOf = new Map<RowKey, Map<string, KitPartUse[]>>();
  const opsWithUses = new Set<RowKey | null>();
  for (const op of opKeys) {
    const steps = model.children.get(groupKey(op, "step")) ?? EMPTY_KEYS;
    steps.forEach((step) => {
      for (const link of model.links.get(step) ?? []) {
        if (link.entity !== "materialStep" || isGone(model, link.target))
          continue;
        const use = {
          step,
          number: stepNumber(model, step),
          quantity: link.quantity
        };
        const list = stepsOf.get(link.target);
        if (list) list.push(use);
        else stepsOf.set(link.target, [use]);
      }
      for (const use of model.uses.get(step) ?? []) {
        if (isGone(model, use.kit)) continue;
        let parts = usesOf.get(use.kit);
        if (!parts) usesOf.set(use.kit, (parts = new Map()));
        const at = { step, operation: op, quantity: use.quantity };
        const list = parts.get(use.itemId);
        if (list) list.push(at);
        else parts.set(use.itemId, [at]);
        opsWithUses.add(op);
      }
    });
  }

  const kitPartsOf = (
    key: RowKey,
    v: Readonly<Record<string, unknown>>
  ): KitPart[] | null => {
    const id = model.rows.get(key)!.id;
    const contents = id ? head.kitContents.get(id) : undefined;
    const isKit = (v.methodType === "Make to Order" && !!v.kit) || !!contents;
    if (!isKit) return null;
    return [...(contents ?? [])].map(([itemId, perKit]) => {
      const uses = usesOf.get(key)?.get(itemId) ?? [];
      const placed = uses.reduce((sum, use) => sum + use.quantity, 0);
      return {
        itemId,
        perKit,
        uses,
        unplaced: Math.max(0, round(perKit - placed))
      };
    });
  };

  const issuedOf = (
    key: RowKey,
    v: Readonly<Record<string, unknown>>
  ): MaterialIssued | null => {
    if (!recorded) return null;
    const id = model.rows.get(key)!.id;
    return {
      quantity: (id && recorded.materialIssued.get(id)) || 0,
      required:
        v.estimatedQuantity == null ? null : Number(v.estimatedQuantity),
      tracked: (id && recorded.trackedIssued.get(id)) || []
    };
  };

  const childMethodOf = (
    key: RowKey,
    v: Readonly<Record<string, unknown>>
  ): string | null => {
    if (v.methodType !== "Make to Order") return null;
    if (typeof v.materialMakeMethodId === "string" && v.materialMakeMethodId)
      return v.materialMakeMethodId;
    const id = model.rows.get(key)!.id;
    // A line not saved as Make to Order yet links the item's method when it
    // is: the save sets it so.
    return (
      (id && head.childMethods[id]) ||
      head.labels.items[text(v.itemId)]?.makeMethodId ||
      null
    );
  };

  const toRow = (key: RowKey, operation: RowKey | null): MaterialRow => {
    const v = values(key);
    const itemId = text(v.itemId);
    const item = head.labels.items[itemId];
    return {
      key,
      itemId,
      quantity: Number(v.quantity ?? 0),
      unit:
        (v.unitOfMeasureCode as string | null) ??
        item?.unitOfMeasureCode ??
        null,
      consumption: materialConsumption(
        {
          itemType: text(v.itemType),
          methodType: text(v.methodType),
          itemTrackingType: item?.itemTrackingType ?? null,
          kit: !!v.kit,
          storageUnitIds: storageUnitIdsOf(v),
          operationId: operation
        },
        firstOperation
      ) as RowConsumption,
      steps: stepsOf.get(key) ?? [],
      kitParts: kitPartsOf(key, v),
      childMethodId: childMethodOf(key, v),
      issued: issuedOf(key, v),
      off: isOff(model, key)
    };
  };

  const loose = (model.children.get(groupKey(level, "material")) ?? EMPTY_KEYS)
    .filter((key) => !isGone(model, key))
    .map((key) => toRow(key, null));

  if (opKeys.length === 0)
    return loose.length
      ? [{ operation: null, label: null, name: null, rows: loose }]
      : [];

  return opKeys.flatMap((op) => {
    const rows = (model.children.get(groupKey(op, "material")) ?? EMPTY_KEYS)
      .filter((key) => !isGone(model, key))
      .map((key) => toRow(key, op));
    if (op === firstOperation) rows.push(...loose);
    if (rows.length === 0 && !opsWithUses.has(op)) return [];
    return [
      {
        operation: op,
        label: operationLabel(model, op) || null,
        name: text(values(op).description) || null,
        rows
      }
    ];
  });
}

/** A kit part an operation's step takes, issued earlier with its kit. */
export type KitUseAt = {
  /** The kit line's key and the part's item: one line per kit part and step. */
  kit: RowKey;
  kitItemId: string;
  itemId: string;
  step: RowKey;
  quantity: number;
};

/**
 * PURE. The kit parts each operation's steps take, by operation, in the order
 * the kit lines and their parts are listed: what an operation that only takes
 * kit parts has to show under its name.
 */
export function kitUsesByOperation(
  groups: readonly MaterialGroup[]
): Map<RowKey, KitUseAt[]> {
  const byOperation = new Map<RowKey, KitUseAt[]>();
  for (const group of groups)
    for (const row of group.rows)
      for (const part of row.kitParts ?? [])
        for (const use of part.uses) {
          if (!use.operation) continue;
          const list = byOperation.get(use.operation) ?? [];
          list.push({
            kit: row.key,
            kitItemId: row.itemId,
            itemId: part.itemId,
            step: use.step,
            quantity: use.quantity
          });
          byOperation.set(use.operation, list);
        }
  return byOperation;
}

/** A correction's own parts: its number ("C1"), its name and its part groups. */
export type CorrectionMaterials = {
  correction: RowKey;
  number: number;
  name: string;
  groups: MaterialGroup[];
};

/**
 * PURE. Each correction's own parts, as `buildMaterialsList` groups the
 * routing's, in the corrections' order, drafts included. A correction with
 * no parts is left out.
 */
export function buildCorrectionMaterials(
  model: MethodModel,
  head: Pick<MethodDocument, "kitContents" | "labels" | "childMethods">
): CorrectionMaterials[] {
  const numbers = correctionNumbers(model);
  return (model.children.get(groupKey(null, "correction")) ?? EMPTY_KEYS)
    .filter((key) => !isGone(model, key))
    .flatMap((correction) => {
      const groups = buildMaterialsList(model, head, undefined, correction);
      if (groups.length === 0) return [];
      const row = model.rows.get(correction)!;
      return [
        {
          correction,
          number: numbers.get(correction) ?? 0,
          name: text(rowValues(row, model.edits.get(correction)).name),
          groups
        }
      ];
    });
}

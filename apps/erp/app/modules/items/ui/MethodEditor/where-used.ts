// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { MethodDocument } from "../../items.utils";
import {
  EMPTY_KEYS,
  groupKey,
  isGone,
  operationNumbers,
  type MethodModel,
  type RowKey,
  rowValues
} from "./state/model";

/** An operation's column, or `null`: parts issued to no operation. */
export type WhereUsedColumn = RowKey | null;

export type WhereUsedCell = {
  quantity: number;
  /** The names of the steps that use it. */
  steps: string[];
  /** The lines the cell stands for: dragging the cell moves them. None for a kit part's points of use. */
  sources: RowKey[];
};

export type WhereUsedRow = {
  key: string;
  entity: "material" | "tool";
  itemId: string;
  unitOfMeasureCode: string | null;
  /** A part inside a kit line, shown where its steps use it, not where the kit is issued. */
  via?: { kit: RowKey; kitItemId: string };
  cells: Map<WhereUsedColumn, WhereUsedCell>;
  /** What the method supplies: the sum of its own lines, or the quantity per kit. Null when unknown. */
  total: number | null;
};

export type WhereUsedOperation = {
  key: RowKey;
  order: string;
  description: string;
};

export type WhereUsed = {
  /** The columns, in operation order. */
  operations: WhereUsedOperation[];
  hasNoOperation: boolean;
  rows: WhereUsedRow[];
};

const text = (value: unknown) => (value == null ? "" : String(value));
const newCell = (): WhereUsedCell => ({ quantity: 0, steps: [], sources: [] });

/**
 * PURE. Each part and tool of the method against its operations, as the
 * editor holds them now: a row per item, a cell per operation that holds it,
 * with the quantity and the steps linked to it. A kit's parts show at their
 * saved points of use (`head.materialUses`), which the editor does not change.
 */
export function buildWhereUsed(
  model: MethodModel,
  head: Pick<MethodDocument, "materialUses" | "kitContents">
): WhereUsed {
  const values = (key: RowKey) =>
    rowValues(model.rows.get(key)!, model.edits.get(key));
  const opKeys = model.children.get(groupKey(null, "operation")) ?? EMPTY_KEYS;
  const numbers = operationNumbers(model);
  const operations = opKeys.map((key) => {
    const v = values(key);
    return {
      key,
      order: String(numbers.get(key) ?? ""),
      description: text(v.description)
    };
  });

  // Step names by the tool or part line they link to.
  const stepsOf = new Map<RowKey, string[]>();
  for (const [step, links] of model.links) {
    if (!model.rows.has(step) || isGone(model, step)) continue;
    const name = text(values(step).name);
    for (const link of links) {
      const list = stepsOf.get(link.target);
      if (list) list.push(name);
      else stepsOf.set(link.target, [name]);
    }
  }

  const rows = new Map<string, WhereUsedRow>();
  const addLine = (
    entity: "material" | "tool",
    key: RowKey,
    column: WhereUsedColumn
  ) => {
    const v = values(key);
    const itemId = text(entity === "tool" ? v.toolId : v.itemId);
    const id = `${entity}:${itemId}`;
    let row = rows.get(id);
    if (!row) {
      row = {
        key: id,
        entity,
        itemId,
        unitOfMeasureCode: (v.unitOfMeasureCode as string | null) ?? null,
        cells: new Map(),
        total: 0
      };
      rows.set(id, row);
    }
    const quantity = Number(v.quantity ?? 0);
    let cell = row.cells.get(column);
    if (!cell) row.cells.set(column, (cell = newCell()));
    cell.quantity += quantity;
    cell.sources.push(key);
    const steps = stepsOf.get(key);
    if (steps) cell.steps.push(...steps);
    row.total = (row.total ?? 0) + quantity;
  };

  for (const key of model.children.get(groupKey(null, "material")) ??
    EMPTY_KEYS)
    addLine("material", key, null);
  for (const op of opKeys)
    for (const key of model.children.get(groupKey(op, "material")) ??
      EMPTY_KEYS)
      addLine("material", key, op);

  // Saved ids to rows still on the method, for the points of use.
  const live = new Map<string, RowKey>();
  for (const row of model.rows.values())
    if (
      row.id &&
      (row.entity === "material" || row.entity === "step") &&
      !isGone(model, row.key)
    )
      live.set(row.id, row.key);

  const kitParts = new Map<string, WhereUsedRow>();
  for (const use of head.materialUses) {
    const kit = live.get(use.kitMaterialId);
    const step = live.get(use.stepId);
    if (!kit || !step) continue;
    const id = `kit:${kit}:${use.itemId}`;
    let row = kitParts.get(id);
    if (!row) {
      row = {
        key: id,
        entity: "material",
        itemId: use.itemId,
        unitOfMeasureCode: null,
        via: { kit, kitItemId: text(values(kit).itemId) },
        cells: new Map(),
        total: head.kitContents.get(use.kitMaterialId)?.get(use.itemId) ?? null
      };
      kitParts.set(id, row);
    }
    const column = model.parent.get(step) ?? null;
    let cell = row.cells.get(column);
    if (!cell) row.cells.set(column, (cell = newCell()));
    cell.quantity += Number(use.quantity);
    cell.steps.push(text(values(step).name));
  }
  // A kit's parts follow the kit's own row.
  const partsOfKit = new Map<string, WhereUsedRow[]>();
  for (const row of kitParts.values()) {
    const owner = `material:${row.via!.kitItemId}`;
    const list = partsOfKit.get(owner);
    if (list) list.push(row);
    else partsOfKit.set(owner, [row]);
  }

  for (const op of opKeys)
    for (const key of model.children.get(groupKey(op, "tool")) ?? EMPTY_KEYS)
      addLine("tool", key, op);

  const ordered = [...rows.values()].flatMap((row) => [
    row,
    ...(partsOfKit.get(row.key) ?? [])
  ]);

  return {
    operations,
    hasNoOperation: ordered.some((row) => row.cells.has(null)),
    rows: ordered
  };
}

/**
 * PURE. The lines a cell dropped on another column moves. Empty when the drop
 * changes nothing; a tool always sits on an operation.
 */
export function cellDropKeys(
  cell: WhereUsedCell,
  from: WhereUsedColumn,
  to: WhereUsedColumn
): RowKey[] {
  if (from === to) return [];
  return to === null
    ? cell.sources.filter((key) => !key.startsWith("tool:"))
    : cell.sources;
}

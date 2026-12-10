// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { MethodChange } from "../../items.models";
import type { MethodRow } from "../../items.utils";
import { markKey, type WorkingCopy } from "./apply-changes";

/** The column of parts issued to no operation. */
export const NO_OPERATION = "";

export type WhereUsedSource = {
  entity: "material" | "tool";
  lineageId: string;
};

export type WhereUsedCell = {
  quantity: number;
  /** The steps at this operation that use it. */
  steps: string[];
  /** The rows the cell stands for: dragging the cell moves them. None for a kit part's points of use. */
  sources: WhereUsedSource[];
};

export type WhereUsedRow = {
  key: string;
  entity: "material" | "tool";
  itemId: string;
  unitOfMeasureCode: string | null;
  /** A part inside a kit line, shown where its steps use it, not where the kit is issued. */
  via?: { kitLineageId: string; kitItemId: string };
  /** By operation lineage, or `NO_OPERATION`. */
  cells: Map<string, WhereUsedCell>;
  /** What the method supplies: the sum of its own lines, or the quantity per kit. Null when unknown. */
  total: number | null;
};

export type WhereUsed = {
  /** The columns, in operation order. */
  operations: MethodRow[];
  hasNoOperation: boolean;
  rows: WhereUsedRow[];
};

const byOrder = (column: string) => (a: MethodRow, b: MethodRow) =>
  Number(a[column] ?? 0) - Number(b[column] ?? 0) ||
  (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * PURE. Each part and tool of the method against its operations: a row per
 * item, a cell per operation that holds it, with the quantity and the steps
 * that use it there. A kit's parts show at their points of use. One pass per
 * entity, through maps.
 */
export function buildWhereUsed(
  working: WorkingCopy,
  materialOperation: string
): WhereUsed {
  const { doc, marks } = working;
  const live = (entity: string) =>
    doc.rows[entity as keyof typeof doc.rows].filter(
      (row) => marks.get(markKey(entity, row.lineageId)) !== "deleted"
    );

  const operations = live("operation").sort(byOrder("order"));
  const operationLineage = new Map(
    operations.map((op) => [op.id, op.lineageId])
  );
  const steps = new Map(live("step").map((step) => [step.id, step]));
  const columnOf = (operationId: unknown) =>
    operationLineage.get(operationId as string) ?? NO_OPERATION;

  const stepNames = (links: { owner: string; stepId: string }[]) => {
    const names = new Map<string, string[]>();
    for (const link of links) {
      const step = steps.get(link.stepId);
      if (!step) continue;
      const list = names.get(link.owner) ?? [];
      list.push(String(step.name ?? ""));
      names.set(link.owner, list);
    }
    return names;
  };
  const materialSteps = stepNames(
    doc.materialSteps.map((l) => ({ owner: l.materialId, stepId: l.stepId }))
  );
  const toolSteps = stepNames(
    doc.toolSteps.map((l) => ({ owner: l.toolId, stepId: l.stepId }))
  );

  const rows = new Map<string, WhereUsedRow>();
  const addLine = (
    entity: "material" | "tool",
    itemKey: string,
    line: MethodRow,
    column: string,
    stepList: string[]
  ) => {
    const key = `${entity}:${itemKey}`;
    let row = rows.get(key);
    if (!row) {
      row = {
        key,
        entity,
        itemId: itemKey,
        unitOfMeasureCode: (line.unitOfMeasureCode as string) ?? null,
        cells: new Map(),
        total: 0
      };
      rows.set(key, row);
    }
    const quantity = Number(line.quantity ?? 0);
    const cell = row.cells.get(column) ?? {
      quantity: 0,
      steps: [],
      sources: []
    };
    cell.quantity += quantity;
    cell.steps.push(...stepList);
    cell.sources.push({ entity, lineageId: line.lineageId });
    row.cells.set(column, cell);
    row.total = (row.total ?? 0) + quantity;
  };

  const materials = live("material").sort(byOrder("order"));
  for (const line of materials) {
    addLine(
      "material",
      line.itemId as string,
      line,
      columnOf(line[materialOperation]),
      materialSteps.get(line.id) ?? []
    );
  }

  const kits = new Map(materials.map((line) => [line.id, line]));
  const kitRows = new Map<string, WhereUsedRow>();
  for (const use of doc.materialUses) {
    const kit = kits.get(use.kitMaterialId);
    const step = steps.get(use.stepId);
    if (!kit || !step) continue;
    const key = `kit:${kit.lineageId}:${use.itemId}`;
    let row = kitRows.get(key);
    if (!row) {
      row = {
        key,
        entity: "material",
        itemId: use.itemId,
        unitOfMeasureCode: null,
        via: { kitLineageId: kit.lineageId, kitItemId: kit.itemId as string },
        cells: new Map(),
        total: doc.kitContents.get(kit.id)?.get(use.itemId) ?? null
      };
      kitRows.set(key, row);
    }
    const column = columnOf(step.operationId);
    const cell = row.cells.get(column) ?? {
      quantity: 0,
      steps: [],
      sources: []
    };
    cell.quantity += Number(use.quantity);
    cell.steps.push(String(step.name ?? ""));
    row.cells.set(column, cell);
  }
  // A kit's parts follow the kit's own row.
  const partsOfKit = new Map<string, WhereUsedRow[]>();
  for (const row of kitRows.values()) {
    const owner = `material:${row.via!.kitItemId}`;
    partsOfKit.set(owner, [...(partsOfKit.get(owner) ?? []), row]);
  }

  for (const line of live("tool")) {
    addLine(
      "tool",
      line.toolId as string,
      line,
      columnOf(line.operationId),
      toolSteps.get(line.id) ?? []
    );
  }

  const ordered = [...rows.values()].flatMap((row) => [
    row,
    ...(partsOfKit.get(row.key) ?? [])
  ]);

  return {
    operations,
    hasNoOperation: ordered.some((row) => row.cells.has(NO_OPERATION)),
    rows: ordered
  };
}

/**
 * PURE. The moves a cell dropped on another operation makes: one per row it
 * stands for. Empty when the drop changes nothing or cannot be made: a tool
 * always sits on an operation.
 */
export function cellDropChanges(
  cell: WhereUsedCell,
  fromColumn: string,
  toColumn: string
): Extract<MethodChange, { op: "move" }>[] {
  if (fromColumn === toColumn) return [];
  return cell.sources.flatMap((source) =>
    source.entity === "tool" && toColumn === NO_OPERATION
      ? []
      : [
          {
            op: "move" as const,
            entity: source.entity,
            lineageId: source.lineageId,
            to: {
              operation:
                toColumn === NO_OPERATION ? null : { lineageId: toColumn }
            }
          }
        ]
  );
}

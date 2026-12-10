// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { MethodChange } from "../../items.models";
import type { MethodRow } from "../../items.utils";
import { markKey, type RowMark, type WorkingCopy } from "./apply-changes";

export type OutlineRow = { row: MethodRow; key: string; mark?: RowMark };

export type OutlineOperation = OutlineRow & {
  steps: OutlineRow[];
  tools: OutlineRow[];
  parameters: OutlineRow[];
  parts: OutlineRow[];
};

export type Outline = {
  operations: OutlineOperation[];
  /** Parts on no operation: issued to the job, not to a step. */
  unassignedParts: OutlineRow[];
};

const byNumber = (column: string) => (a: OutlineRow, b: OutlineRow) =>
  Number(a.row[column] ?? 0) - Number(b.row[column] ?? 0) ||
  (a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0);

/**
 * PURE. The working copy as the outline shows it: operations in order, each
 * with its steps, tools, parameters and parts, and the parts on no operation.
 * One pass per entity, through maps.
 */
export function buildOutline(
  working: WorkingCopy,
  materialOperation: string
): Outline {
  const { rows } = working.doc;
  const outlineRow = (entity: string, row: MethodRow): OutlineRow => {
    const key = markKey(entity, row.lineageId);
    const mark = working.marks.get(key);
    return mark ? { row, key, mark } : { row, key };
  };
  const operations = new Map<string, OutlineOperation>(
    rows.operation.map((row) => [
      row.id,
      {
        ...outlineRow("operation", row),
        steps: [],
        tools: [],
        parameters: [],
        parts: []
      }
    ])
  );
  for (const [entity, list] of [
    ["step", "steps"],
    ["tool", "tools"],
    ["parameter", "parameters"]
  ] as const) {
    for (const row of rows[entity]) {
      operations
        .get(row.operationId as string)
        ?.[list].push(outlineRow(entity, row));
    }
  }
  const unassignedParts: OutlineRow[] = [];
  for (const row of rows.material) {
    const operation = operations.get(row[materialOperation] as string);
    (operation?.parts ?? unassignedParts).push(outlineRow("material", row));
  }
  for (const operation of operations.values()) {
    operation.steps.sort(byNumber("sortOrder"));
    operation.parts.sort(byNumber("order"));
  }
  return {
    operations: [...operations.values()].sort(byNumber("order")),
    unassignedParts: unassignedParts.sort(byNumber("order"))
  };
}

const lineageOf = (key: string) => key.slice(key.indexOf(":") + 1);
const entityOf = (key: string) => key.slice(0, key.indexOf(":"));

/**
 * PURE. The move a drop makes: an operation dropped on another takes its
 * place; a step dropped on a step goes after it (or first, dropped on the
 * first one from below), and on an operation goes to its end. Null when the
 * drop changes nothing.
 */
export function dropChange(
  outline: Outline,
  activeKey: string,
  overKey: string
): Extract<MethodChange, { op: "move" }> | null {
  if (activeKey === overKey) return null;
  const entity = entityOf(activeKey);
  const ops = outline.operations;

  if (entity === "operation") {
    if (entityOf(overKey) !== "operation") return null;
    const from = ops.findIndex((op) => op.key === activeKey);
    const to = ops.findIndex((op) => op.key === overKey);
    if (from < 0 || to < 0) return null;
    // Moving down lands after the target; moving up lands before it.
    const after = from < to ? ops[to] : ops[to - 1];
    return {
      op: "move",
      entity: "operation",
      lineageId: lineageOf(activeKey),
      to: {},
      position: { after: after ? { lineageId: after.row.lineageId } : null }
    };
  }

  if (entity !== "step") return null;
  const operation =
    entityOf(overKey) === "operation"
      ? ops.find((op) => op.key === overKey)
      : ops.find((op) => op.steps.some((s) => s.key === overKey));
  if (!operation) return null;
  const steps = operation.steps.filter((s) => s.key !== activeKey);
  let after: OutlineRow | undefined;
  if (entityOf(overKey) === "operation") {
    after = steps.at(-1);
  } else {
    const fromIndex = operation.steps.findIndex((s) => s.key === activeKey);
    const overIndex = operation.steps.findIndex((s) => s.key === overKey);
    // Within one operation, moving up lands before the target.
    const before = fromIndex >= 0 && overIndex < fromIndex;
    const at = steps.findIndex((s) => s.key === overKey);
    after = before ? steps[at - 1] : steps[at];
  }
  return {
    op: "move",
    entity: "step",
    lineageId: lineageOf(activeKey),
    to: { operation: { lineageId: operation.row.lineageId } },
    position: { after: after ? { lineageId: after.row.lineageId } : null }
  };
}

const STEP_COPY_FIELDS = [
  "description",
  "type",
  "required",
  "unitOfMeasureCode",
  "minValue",
  "maxValue",
  "listValues",
  "fileTypes",
  "photoCaptures"
] as const;
const SLIDE_COPY_FIELDS = [
  "imagePath",
  "modelUploadId",
  "caption",
  "sortOrder",
  "size",
  "annotations"
] as const;

const pick = (row: MethodRow, fields: readonly string[]) =>
  Object.fromEntries(
    fields.flatMap((field) =>
      row[field] === undefined ? [] : [[field, row[field]]]
    )
  );

/**
 * PURE. The changes that copy a step, with its slides and its part and tool
 * links, right after it on the same operation. Rows the draft deletes are not
 * copied. `newRef` makes each new row's ref, which is also its lineage.
 */
export function duplicateStepChanges(
  working: WorkingCopy,
  stepLineageId: string,
  copyName: (name: string) => string,
  newRef: () => string
): MethodChange[] {
  const { doc, marks } = working;
  const step = doc.rows.step.find((s) => s.lineageId === stepLineageId);
  const operation =
    step && doc.rows.operation.find((o) => o.id === step.operationId);
  if (!step || !operation) return [];
  const live = (entity: string, row: MethodRow) =>
    marks.get(markKey(entity, row.lineageId)) !== "deleted";
  const lineageById = (rows: MethodRow[]) =>
    new Map(rows.map((row) => [row.id, row.lineageId]));
  const tools = lineageById(doc.rows.tool);
  const materials = lineageById(doc.rows.material);

  const ref = newRef();
  const parent = { ref };
  return [
    {
      op: "create",
      entity: "step",
      ref,
      lineageId: ref,
      parent: { lineageId: operation.lineageId },
      position: { after: { lineageId: step.lineageId } },
      fields: {
        ...pick(step, STEP_COPY_FIELDS),
        name: copyName(String(step.name ?? ""))
      }
    },
    ...doc.rows.slide
      .filter((slide) => slide.stepId === step.id && live("slide", slide))
      .map((slide): MethodChange => {
        const slideRef = newRef();
        return {
          op: "create",
          entity: "slide",
          ref: slideRef,
          lineageId: slideRef,
          parent,
          fields: pick(slide, SLIDE_COPY_FIELDS)
        };
      }),
    ...doc.toolSteps
      .filter((link) => link.stepId === step.id && tools.has(link.toolId))
      .map((link): MethodChange => ({
        op: "create",
        entity: "toolStep",
        ref: newRef(),
        parent,
        fields: { tool: { lineageId: tools.get(link.toolId)! } }
      })),
    ...doc.materialSteps
      .filter(
        (link) => link.stepId === step.id && materials.has(link.materialId)
      )
      .map((link): MethodChange => ({
        op: "create",
        entity: "materialStep",
        ref: newRef(),
        parent,
        fields: {
          material: { lineageId: materials.get(link.materialId)! },
          quantity: link.quantity
        }
      }))
  ];
}

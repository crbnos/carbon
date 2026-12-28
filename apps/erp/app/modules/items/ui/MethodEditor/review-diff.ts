// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import type { MethodEntity } from "~/modules/items/items.models";
import {
  METHOD_ROOT_TABLES,
  type MethodLabels,
  type MethodRefusal,
  type MethodRowEntity,
  newTriggerName,
  type RevisionChange
} from "~/modules/items/items.utils";
import { stepNumber } from "./corrections";
import {
  correctionNumbers,
  EMPTY_KEYS,
  EMPTY_TRIGGERS,
  groupKey,
  isGone,
  isCorrectionKey,
  issueKey,
  levelLineage,
  listedRows,
  type MethodModel,
  operationLabel,
  operationLabels,
  type RowKey,
  rowKey,
  rowValues,
  savedOperationLabel
} from "./state/model";
import { diffWords, type WordPart } from "./word-diff";

// The review's view of the server's preview: the diff, grouped by the
// operation each change belongs to, with every field labelled and every id
// named. The server decides what changes and what is refused; this only lays
// its answer out.

/** A value as the review shows it, before it is translated and formatted. */
export type ReviewValue =
  | { type: "empty" }
  | { type: "text"; text: string }
  | { type: "number"; value: number; unit: string | null }
  | { type: "boolean"; value: boolean }
  /** `order` null: the whole method, no operation. */
  | { type: "operation"; order: string | null }
  | { type: "count"; value: number }
  /** How an operation runs: after the one before it, or at the same time. */
  | { type: "sequence"; together: boolean }
  /** A document or file the review cannot name. */
  | { type: "attached" }
  /** A measurement result past a limit: "Above 22.02 mm"; `value` null when the step has none. */
  | {
      type: "limit";
      side: "above" | "below";
      value: number | null;
      unit: string | null;
    };

export type ReviewField = {
  field: string;
  label: MessageDescriptor;
  before: ReviewValue;
  after: ReviewValue;
  /** Text worth reading word by word: what was struck out and what was written. */
  diff: WordPart[] | null;
};

/** Where a row went among its siblings. */
export type ReviewPosition = {
  /** 1-based places among the same rows before and after; null when unknown. */
  from: number | null;
  to: number | null;
  /** The row now right after it; null when it is now last. */
  above: string | null;
};

export type ReviewRow = {
  /** The row's `issueKey`: refusals and conflicts name rows the same way. */
  key: string;
  /** A work instruction is shown as its operation. */
  entity: Exclude<MethodEntity, "workInstruction">;
  op: "create" | "update" | "delete";
  /** The row's own name: a description, a step name, an item's ID. */
  name: string | null;
  /** A step's number; a link's step. */
  step: string | null;
  /** A link's step name. */
  stepName: string | null;
  move: { from: ReviewValue; to: ReviewValue } | null;
  /** Placed elsewhere among the same siblings. */
  reordered: boolean;
  /** Where a reordered row went, when the editor knows (not for history). */
  position: ReviewPosition | null;
  /** Made by the server for another change (a tool that follows its step). */
  auto: boolean;
  /** The row whose change carried this one along: a step that moved with its tools and parts. */
  causedBy: string | null;
  fields: ReviewField[];
  refusals: MethodRefusal[];
};

export type ReviewGroup = {
  /**
   * null: rows on no operation (parts for the whole method). A correction's
   * own group (the correction, its triggers, its parts on no operation) is
   * keyed by the correction.
   */
  operation: RowKey | null;
  order: string | null;
  name: string | null;
  /** The correction the group's rows belong to: its number ("C1") and name. Null on the routing. */
  correction: {
    key: RowKey;
    number: number | null;
    name: string | null;
  } | null;
  rows: ReviewRow[];
};

type Show =
  | "text"
  | "number"
  | "boolean"
  | "item"
  | "process"
  | "workCenter"
  | "procedure"
  | "supplierProcess"
  | "document"
  | "richText"
  | "list"
  | "operation"
  | "target"
  | "step"
  | "correction"
  | "sequence";

type FieldSpec = { label: MessageDescriptor; show: Show; unit?: string };

const ISSUED_TO: FieldSpec = { label: msg`Issued to`, show: "operation" };

/** Every field a change may write (`EDITABLE_FIELDS`), by name. */
const FIELDS: Record<string, FieldSpec> = {
  description: { label: msg`Description`, show: "text" },
  processId: { label: msg`Process`, show: "process" },
  workCenterId: { label: msg`Work center`, show: "workCenter" },
  operationType: { label: msg`Type`, show: "text" },
  operationOrder: { label: msg`Runs`, show: "sequence" },
  setupTime: { label: msg`Setup time`, show: "number", unit: "setupUnit" },
  setupUnit: { label: msg`Setup time unit`, show: "text" },
  laborTime: { label: msg`Labor time`, show: "number", unit: "laborUnit" },
  laborUnit: { label: msg`Labor time unit`, show: "text" },
  machineTime: {
    label: msg`Machine time`,
    show: "number",
    unit: "machineUnit"
  },
  machineUnit: { label: msg`Machine time unit`, show: "text" },
  operationSupplierProcessId: {
    label: msg`Supplier`,
    show: "supplierProcess"
  },
  operationMinimumCost: { label: msg`Minimum cost`, show: "number" },
  operationLeadTime: { label: msg`Lead time (days)`, show: "number" },
  operationUnitCost: { label: msg`Supplier unit cost`, show: "number" },
  workInstruction: { label: msg`Work instruction`, show: "richText" },
  procedureId: { label: msg`Procedure`, show: "procedure" },
  assemblyInstructionId: {
    label: msg`Assembly instruction`,
    show: "document"
  },
  inspectionDocumentId: { label: msg`Inspection plan`, show: "document" },
  tags: { label: msg`Tags`, show: "list" },
  customFields: { label: msg`Custom fields`, show: "list" },
  laborRate: { label: msg`Labor rate`, show: "number" },
  machineRate: { label: msg`Machine rate`, show: "number" },
  overheadRate: { label: msg`Overhead rate`, show: "number" },
  name: { label: msg`Name`, show: "text" },
  required: { label: msg`Required`, show: "boolean" },
  // Invisible: left off the jobs and quotes made from the method.
  active: { label: msg`Visible`, show: "boolean" },
  type: { label: msg`Step type`, show: "text" },
  unitOfMeasureCode: { label: msg`Unit of measure`, show: "text" },
  minValue: { label: msg`Minimum`, show: "number" },
  maxValue: { label: msg`Maximum`, show: "number" },
  listValues: { label: msg`Options`, show: "list" },
  fileTypes: { label: msg`File types`, show: "list" },
  // JSON setups: the review says they changed, not how.
  photoCaptures: { label: msg`Photos`, show: "document" },
  inspectionSpec: { label: msg`Results`, show: "document" },
  imagePath: { label: msg`Image`, show: "document" },
  caption: { label: msg`Caption`, show: "text" },
  size: { label: msg`Size`, show: "text" },
  annotations: { label: msg`Annotations`, show: "list" },
  modelUploadId: { label: msg`3D model`, show: "document" },
  key: { label: msg`Parameter`, show: "text" },
  value: { label: msg`Value`, show: "text" },
  toolId: { label: msg`Tool`, show: "item" },
  quantity: { label: msg`Quantity`, show: "number" },
  itemId: { label: msg`Item`, show: "item" },
  itemType: { label: msg`Item type`, show: "text" },
  methodType: { label: msg`Source`, show: "text" },
  scrapQuantity: {
    label: msg`Scrap quantity`,
    show: "number",
    unit: "unitOfMeasureCode"
  },
  kit: { label: msg`Issue its parts into this job`, show: "boolean" },
  sourcingType: { label: msg`Sourcing`, show: "text" },
  storageUnitIds: { label: msg`Storage units`, show: "list" },
  storageUnitId: { label: msg`Storage unit`, show: "document" },
  unitCost: { label: msg`Unit cost`, show: "number" },
  unitCostSource: { label: msg`Unit cost from`, show: "text" },
  estimatedQuantity: {
    label: msg`Estimated quantity`,
    show: "number",
    unit: "unitOfMeasureCode"
  },
  requiresBatchTracking: { label: msg`Batch tracked`, show: "boolean" },
  requiresSerialTracking: { label: msg`Serial tracked`, show: "boolean" },
  methodOperationId: ISSUED_TO,
  quoteOperationId: ISSUED_TO,
  jobOperationId: ISSUED_TO
};

/** Where one entity's field means something else than the same name elsewhere. */
const ENTITY_FIELDS: Record<string, FieldSpec> = {
  "correction.returnTo": { label: msg`Then`, show: "text" },
  "correction.targetOperation": { label: msg`Goes back to`, show: "target" },
  "correction.targetStep": { label: msg`Starts at step`, show: "step" },
  "correction.maxAttempts": { label: msg`Max per unit`, show: "number" },
  "correctionTrigger.correction": {
    label: msg`Correction`,
    show: "correction"
  },
  "correctionTrigger.listValue": { label: msg`Result`, show: "text" },
  "correctionTrigger.measurementCondition": {
    label: msg`Result`,
    show: "text"
  },
  "step.description": { label: msg`Instructions`, show: "richText" },
  "step.key": { label: msg`Step key`, show: "text" },
  "material.quantity": {
    label: msg`Quantity per parent`,
    show: "number",
    unit: "unitOfMeasureCode"
  }
};

/** PURE. A field's label and how its value shows; undefined for a field the review hides. */
export function fieldSpec(
  entity: MethodEntity,
  field: string
): FieldSpec | undefined {
  return ENTITY_FIELDS[`${entity}.${field}`] ?? FIELDS[field];
}

const text = (value: unknown) =>
  value === null || value === undefined || value === "" ? null : String(value);

const TAG = /<[^>]+>/g;

/** PURE. A rich text value (tiptap JSON, or HTML) as one line of plain text, cut to `max` characters. */
export function plainText(value: unknown, max = 80): string {
  let doc = value;
  if (typeof value === "string" && value.trimStart().startsWith("{")) {
    try {
      doc = JSON.parse(value);
    } catch {
      doc = value;
    }
  }
  const parts: string[] = [];
  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return;
    const { text, content } = node as { text?: unknown; content?: unknown };
    if (typeof text === "string") parts.push(text);
    if (Array.isArray(content)) content.forEach(walk);
  };
  if (typeof doc === "string") parts.push(doc.replace(TAG, " "));
  else walk(doc);
  const line = parts.join(" ").replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** What a review needs to name the rows and values of one method. */
export type ReviewContext = {
  model: MethodModel;
  labels: MethodLabels;
  /** An operation's number ("10"), by lineage: the server's for a planned one. */
  opOrder: (lineageId: string) => string | null;
  /**
   * For a review of the editor's own changes: an operation's label before
   * and after them ("1b"), as the editor shows it. Operations that run
   * together share a number, so the server's stored order says less.
   */
  labelOf:
    | ((key: RowKey) => { before: string | null; after: string | null })
    | null;
};

/** PURE. A row's own name: a description, a step name, an item's ID and name. */
export function rowNameOf(
  labels: MethodLabels,
  entity: ReviewRow["entity"],
  values: Record<string, unknown>
): string | null {
  switch (entity) {
    case "operation":
      return text(values.description);
    case "step":
      return text(values.name);
    case "tool": {
      const item =
        typeof values.toolId === "string"
          ? labels.items[values.toolId]
          : undefined;
      return item ? `${item.readableIdWithRevision} · ${item.name}` : null;
    }
    case "material": {
      const item =
        typeof values.itemId === "string"
          ? labels.items[values.itemId]
          : undefined;
      return item ? `${item.readableIdWithRevision} · ${item.name}` : null;
    }
    case "parameter":
      return text(values.key);
    case "slide":
      return text(values.caption);
    case "correction":
      return text(values.name);
    default:
      return null;
  }
}

/** Where a row sits: its operation's number, the step it is listed under, its place in its list, and the row below it. */
export type ReviewPlace = {
  operation: string | null;
  step: string | null;
  at: number;
  of: number;
  above: string | null;
};

/**
 * PURE. Where `key` sits in `model`: among its siblings, or for a part or
 * tool, in the list of parts and tools it is shown in. Null when it is not
 * there.
 */
export function placeOfRow(
  model: MethodModel,
  labels: MethodLabels,
  key: RowKey
): ReviewPlace | null {
  const row = model.rows.get(key);
  if (!row) return null;
  const parent = model.parent.get(key) ?? null;
  const listed =
    (row.entity === "material" || row.entity === "tool") && parent !== null;
  const steps = parent
    ? (model.children.get(groupKey(parent, "step")) ?? EMPTY_KEYS)
    : EMPTY_KEYS;
  const step =
    listed && parent
      ? ([null, ...steps].find((s) =>
          // Each step has its own list, read once: there is no one list to index.
          // react-doctor-disable-next-line react-doctor/js-set-map-lookups
          listedRows(model, parent, s).includes(key)
        ) ?? null)
      : null;
  const list =
    listed && parent
      ? listedRows(model, parent, step)
      : (model.children.get(groupKey(parent, row.entity)) ?? EMPTY_KEYS);
  const at = list.indexOf(key);
  if (at < 0) return null;
  const name = (k: RowKey) => {
    const r = model.rows.get(k)!;
    return rowNameOf(
      labels,
      r.entity as ReviewRow["entity"],
      rowValues(r, model.edits.get(k))
    );
  };
  const next = list[at + 1];
  const operation =
    parent && model.rows.get(parent)?.entity === "operation"
      ? (operationLabels(model).get(parent) ?? null)
      : null;
  return {
    operation,
    step: step ? name(step) : null,
    at: at + 1,
    of: list.length,
    above: next ? name(next) : null
  };
}

/**
 * PURE. The context of a review; `diff` gives the numbers the server planned.
 * `ofDraft`: the review is of the editor's own changes, so operations take
 * the labels the editor shows ("Op 1b").
 */
export function reviewContext(
  model: MethodModel,
  labels: MethodLabels,
  diff: readonly RevisionChange[] = [],
  ofDraft = false
): ReviewContext {
  if (ofDraft)
    return {
      model,
      labels,
      opOrder: (lineageId) =>
        operationLabels(model).get(rowKey("operation", lineageId)) ?? null,
      labelOf: (key) => ({
        before: savedOperationLabel(model, key),
        after: operationLabel(model, key) || null
      })
    };
  const planned = new Map<string, unknown>();
  for (const entry of diff)
    if (entry.entity === "operation" && entry.fields?.order)
      planned.set(entry.lineageId, entry.fields.order.after);
  return {
    model,
    labels,
    opOrder: (lineageId) => {
      if (planned.has(lineageId)) return text(planned.get(lineageId));
      // The label the editor shows: operations that run together share a number ("3b").
      return operationLabels(model).get(rowKey("operation", lineageId)) ?? null;
    },
    labelOf: null
  };
}

/**
 * PURE. One value of `field` as the review shows it: ids by their names,
 * numbers with `unit`, rich text as a short excerpt.
 */
export function reviewValue(
  ctx: ReviewContext,
  entity: MethodEntity,
  field: string,
  value: unknown,
  unit: unknown = null
): ReviewValue {
  const spec = fieldSpec(entity, field);
  if (spec?.show === "operation")
    return {
      type: "operation",
      order: typeof value === "string" ? ctx.opOrder(value) : null
    };
  // A correction's operation to go back to: a routing operation, by lineage.
  if (spec?.show === "target")
    return typeof value === "string"
      ? { type: "operation", order: ctx.opOrder(value) }
      : { type: "empty" };
  // The step it starts at, by lineage; none is its operation's first.
  if (spec?.show === "step") {
    if (typeof value !== "string") return { type: "empty" };
    const step = rowKey("step", value);
    const row = ctx.model.rows.get(step);
    const name =
      row &&
      rowNameOf(ctx.labels, "step", rowValues(row, ctx.model.edits.get(step)));
    return name ? { type: "text", text: name } : { type: "attached" };
  }
  if (spec?.show === "sequence")
    return value === "With Previous" || value === "After Previous"
      ? { type: "sequence", together: value === "With Previous" }
      : { type: "empty" };
  if (value === null || value === undefined || value === "")
    return { type: "empty" };
  const named = (names: Record<string, string>) =>
    typeof value === "string" && names[value] !== undefined
      ? { type: "text" as const, text: names[value] }
      : { type: "attached" as const };
  switch (spec?.show) {
    case "item": {
      const item =
        typeof value === "string" ? ctx.labels.items[value] : undefined;
      return item
        ? { type: "text", text: item.readableIdWithRevision }
        : { type: "attached" };
    }
    case "process":
      return named(ctx.labels.processes);
    case "workCenter":
      return named(ctx.labels.workCenters);
    case "procedure":
      return named(ctx.labels.procedures);
    case "supplierProcess":
      return named(ctx.labels.supplierProcesses);
    case "correction": {
      const row =
        typeof value === "string"
          ? ctx.model.rows.get(rowKey("correction", value))
          : undefined;
      const name =
        row && text(rowValues(row, ctx.model.edits.get(row.key)).name);
      return name ? { type: "text", text: name } : { type: "attached" };
    }
    case "document":
      return { type: "attached" };
    case "richText": {
      const line = plainText(value);
      return line ? { type: "text", text: line } : { type: "empty" };
    }
    case "boolean":
      return { type: "boolean", value: Boolean(value) };
    case "list":
      if (Array.isArray(value)) {
        return value.every((v) => typeof v === "string")
          ? value.length > 0
            ? { type: "text", text: value.join(", ") }
            : { type: "empty" }
          : { type: "count", value: value.length };
      }
      return typeof value === "object"
        ? { type: "count", value: Object.keys(value).length }
        : { type: "text", text: String(value) };
    case "number": {
      const number = Number(value);
      return Number.isFinite(number)
        ? { type: "number", value: number, unit: text(unit) }
        : { type: "text", text: String(value) };
    }
    default:
      return typeof value === "object"
        ? { type: "attached" }
        : { type: "text", text: String(value) };
  }
}

/** A value in a row's name, untranslated: for tests and any caller without words. */
function defaultNameText(value: ReviewValue): string {
  if (value.type === "limit") {
    const side = value.side === "above" ? "Above" : "Below";
    if (value.value === null)
      return value.side === "above" ? "Above Maximum" : "Below Minimum";
    return [side, value.value, value.unit].filter((p) => p !== null).join(" ");
  }
  return value.type === "text" ? value.text : "";
}

/** A short value ("Task", "Hours/Piece") reads best as before → after. */
const MIN_DIFF_WORDS = 4;
const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

/**
 * PURE. The word diff of a text field: always for rich text, and for plain
 * text when both sides are set and one is a phrase, not a code or a name.
 */
export function textDiff(
  spec: FieldSpec,
  before: unknown,
  after: unknown
): WordPart[] | null {
  if (spec.show === "richText") {
    const a = plainText(before, Number.POSITIVE_INFINITY);
    const b = plainText(after, Number.POSITIVE_INFINITY);
    return a || b ? diffWords(a, b) : null;
  }
  if (spec.show !== "text") return null;
  const a = text(before);
  const b = text(after);
  if (a === null || b === null) return null;
  return Math.max(words(a), words(b)) >= MIN_DIFF_WORDS
    ? diffWords(a, b)
    : null;
}

const ENTITY_RANK: Record<ReviewRow["entity"], number> = {
  operation: 0,
  step: 1,
  slide: 2,
  toolStep: 3,
  materialStep: 3,
  materialUse: 3,
  tool: 4,
  parameter: 5,
  material: 6,
  // A correction's own group tells the correction, then its triggers.
  correction: -2,
  correctionTrigger: -1
};

const ROW_ENTITIES = new Set([
  "operation",
  "step",
  "slide",
  "parameter",
  "tool",
  "material",
  "correction"
]);
const isRowKey = (key: string): key is RowKey =>
  ROW_ENTITIES.has(key.slice(0, key.indexOf(":")));

/**
 * PURE. The server's preview as the review lays it out: one group per
 * operation, in the method's order, then the rows on no operation. A refusal
 * sits on its row; a refused change has no diff entry, so its row is built
 * from the editor's changes. Deletes the server makes with their parent are
 * left out: the parent's row says it.
 */
export function reviewGroups(
  ctx: ReviewContext,
  diff: readonly RevisionChange[],
  refusals: readonly MethodRefusal[],
  /** Words a value in a row's name: a trigger's result. Untranslated by default. */
  nameText: (value: ReviewValue) => string = defaultNameText
): ReviewGroup[] {
  const { model, labels, opOrder } = ctx;
  const materialColumn = METHOD_ROOT_TABLES[model.root.type].materialOperation;
  const keyOfId = new Map<string, RowKey>();
  for (const row of model.rows.values())
    if (row.id) keyOfId.set(row.id, row.key);

  // A correction by the id the server names it by. A correction this save
  // makes takes its id on the server: it is found by its name, unique on
  // the method.
  const correctionOf = new Map<string, RowKey>();
  for (const key of model.rows.keys())
    if (isCorrectionKey(key)) correctionOf.set(levelLineage(key), key);
  for (const entry of diff) {
    if (
      entry.entity !== "correction" ||
      entry.op !== "create" ||
      correctionOf.has(entry.lineageId)
    )
      continue;
    const name = entry.fields?.name?.after;
    const match = [...model.created].find(
      (key) =>
        isCorrectionKey(key) &&
        rowValues(model.rows.get(key)!, model.edits.get(key)).name === name
    );
    if (match) correctionOf.set(entry.lineageId, match);
  }
  const correctionKey = (id: string): RowKey =>
    correctionOf.get(id) ?? rowKey("correction", id);
  /** The level a diff entry or refusal is on: null for the routing, else its correction. */
  const levelOf = (
    correctionId: string | undefined,
    ref?: { lineageId: string } | { ref: string }
  ): RowKey | null => {
    if (correctionId) return correctionKey(correctionId);
    if (!ref) return null;
    return "lineageId" in ref
      ? correctionKey(ref.lineageId)
      : rowKey("correction", ref.ref);
  };
  /** A row's key as the editor and its refusals name it, on its level. */
  const keyOf = (
    entity: ReviewRow["entity"],
    lineageId: string,
    level: RowKey | null,
    fields?: RevisionChange["fields"]
  ): string => {
    if (entity === "correction") return correctionKey(lineageId);
    // Only a new trigger's entry holds its step. The dry run's id for it is
    // not the commit's, so it goes by its step and result, as a tick names it.
    const step = fields?.step?.after;
    if (entity === "correctionTrigger" && typeof step === "string")
      return issueKey(
        entity,
        newTriggerName(step, {
          listValue: fields?.listValue?.after,
          measurementCondition: fields?.measurementCondition?.after
        })
      );
    if (!level) return issueKey(entity, lineageId);
    return `${entity}:${levelLineage(level)}/${lineageId}`;
  };
  /** A trigger as the model holds it now, or as saved. */
  const triggerOf = (id: string) => {
    for (const map of [model.triggers, model.baseTriggers])
      for (const [step, list] of map) {
        const trigger = (list ?? EMPTY_TRIGGERS).find((t) => t.id === id);
        if (trigger) return { step, trigger };
      }
    return null;
  };

  const valuesOf = (key: string) => {
    if (!isRowKey(key)) return undefined;
    const row = model.rows.get(key);
    return row && rowValues(row, model.edits.get(key));
  };
  // A step's limits as this diff leaves them: at that revision, in History.
  const stepFields = new Map<RowKey, NonNullable<RevisionChange["fields"]>>();
  for (const entry of diff)
    if (entry.entity === "step" && entry.fields)
      stepFields.set(
        rowKey("step", entry.lineageId, levelOf(entry.correctionId)),
        entry.fields
      );
  /**
   * A measurement result as its limit: the step's in this diff, else as the
   * method holds it now. Null for any other result.
   */
  const limitOf = (
    condition: unknown,
    step: RowKey | null
  ): ReviewValue | null => {
    if (condition !== "Above Maximum" && condition !== "Below Minimum")
      return null;
    const above = condition === "Above Maximum";
    const field = above ? "maxValue" : "minValue";
    const changed = step ? stepFields.get(step) : undefined;
    const now = step ? valuesOf(step) : undefined;
    const raw = changed?.[field] ? changed[field].after : now?.[field];
    const unit = changed?.unitOfMeasureCode
      ? changed.unitOfMeasureCode.after
      : now?.unitOfMeasureCode;
    const number =
      raw === null || raw === undefined || raw === "" ? NaN : Number(raw);
    return {
      type: "limit",
      side: above ? "above" : "below",
      value: Number.isFinite(number) ? number : null,
      unit: text(unit)
    };
  };
  /** The operation at or above `start`. */
  const operationAbove = (start: RowKey | null | undefined) => {
    for (let k = start ?? null; k; k = model.parent.get(k) ?? null)
      if (k.startsWith("operation:")) return k;
    return null;
  };
  const stepNumberOf = (step: RowKey) => {
    if (model.rows.has(step) && !isGone(model, step)) {
      const number = stepNumber(model, step);
      return number === null ? null : String(number);
    }
    // Removed: the place it had.
    const group = groupKey(model.parent.get(step) ?? null, "step");
    let i = (model.children.get(group) ?? EMPTY_KEYS).indexOf(step);
    if (i < 0) i = (model.baseChildren.get(group) ?? EMPTY_KEYS).indexOf(step);
    return i < 0 ? null : String(i + 1);
  };
  const itemName = (id: unknown) =>
    typeof id === "string"
      ? (labels.items[id]?.readableIdWithRevision ?? null)
      : null;
  const rowName = (
    entity: ReviewRow["entity"],
    values: Record<string, unknown>
  ) => rowNameOf(labels, entity, values);
  /** A link's lineage is `"{tool or part lineage}:…:{step lineage}"`. */
  const linkParts = (
    entity: MethodEntity,
    lineageId: string,
    level: RowKey | null = null
  ) => {
    const parts = lineageId.split(":");
    const step = rowKey("step", parts.at(-1) ?? "", level);
    const target =
      entity === "toolStep"
        ? rowKey("tool", parts[0] ?? "", level)
        : rowKey("material", parts[0] ?? "", level);
    const name =
      entity === "materialUse"
        ? itemName(parts[1])
        : rowName(
            target.startsWith("tool:") ? "tool" : "material",
            valuesOf(target) ?? {}
          );
    return { step, name, target };
  };

  /** The group a row goes in: its operation, or on a correction, its operation there or the correction. */
  const operationOf = (
    entity: ReviewRow["entity"],
    lineageId: string,
    fields: RevisionChange["fields"],
    level: RowKey | null
  ): RowKey | null => {
    if (entity === "correction") return correctionKey(lineageId);
    if (entity === "correctionTrigger") {
      const named = fields?.correction?.after ?? fields?.correction?.before;
      if (typeof named === "string") return correctionKey(named);
      return triggerOf(lineageId)?.trigger.correction ?? null;
    }
    if (entity === "operation") return rowKey(entity, lineageId, level);
    if (
      entity === "toolStep" ||
      entity === "materialStep" ||
      entity === "materialUse"
    )
      return operationAbove(linkParts(entity, lineageId, level).step) ?? level;
    const key = rowKey(entity, lineageId, level);
    if (model.rows.has(key))
      return operationAbove(model.parent.get(key)) ?? level;
    // A row the server made (a tool that follows its step) names its parent by id.
    const parentId =
      fields?.operationId?.after ?? fields?.[materialColumn]?.after;
    return typeof parentId === "string"
      ? (operationAbove(keyOfId.get(parentId)) ?? level)
      : level;
  };

  /** The step a trigger is on: as the model holds it, else as its change names it. */
  const triggerStep = (
    lineageId: string,
    fields: RevisionChange["fields"]
  ): RowKey | null => {
    const found = triggerOf(lineageId);
    if (found) return found.step;
    const stepLineage = fields?.step?.after ?? fields?.step?.before;
    return typeof stepLineage === "string" ? rowKey("step", stepLineage) : null;
  };

  /** A trigger's name: its step and result, and the correction it starts. */
  const triggerName = (
    lineageId: string,
    fields: RevisionChange["fields"]
  ): string | null => {
    const found = triggerOf(lineageId);
    const value = (field: string) =>
      fields?.[field]?.after ?? fields?.[field]?.before;
    const step = triggerStep(lineageId, fields);
    const condition =
      found?.trigger.measurementCondition ??
      text(value("measurementCondition"));
    const limit = limitOf(condition, step);
    const result = limit
      ? nameText(limit)
      : (found?.trigger.listValue ?? condition ?? text(value("listValue")));
    const correctionId = value("correction");
    const correction =
      found?.trigger.correction ??
      (typeof correctionId === "string" ? correctionKey(correctionId) : null);
    const stepName = step ? text(valuesOf(step)?.name) : null;
    const correctionName = correction ? text(valuesOf(correction)?.name) : null;
    const parts = [stepName, result].filter(Boolean).join(" · ");
    return correctionName ? `${parts} → ${correctionName}` : parts || null;
  };

  /** Where a row the editor moved now sits; null when it did not move here (a commit in History). */
  const positionOf = (key: RowKey): ReviewPosition | null => {
    const row = model.rows.get(key);
    if (!row || !model.moved.has(key)) return null;
    const entity = key.slice(0, key.indexOf(":")) as MethodRowEntity;
    const now =
      model.children.get(groupKey(model.parent.get(key) ?? null, entity)) ??
      EMPTY_KEYS;
    const base =
      model.baseChildren.get(groupKey(row.baseParent, entity)) ?? EMPTY_KEYS;
    const at = now.indexOf(key);
    const was = base.indexOf(key);
    const next = at >= 0 ? now[at + 1] : undefined;
    return {
      from: was < 0 ? null : was + 1,
      to: at < 0 ? null : at + 1,
      above: next
        ? rowName(entity as ReviewRow["entity"], valuesOf(next) ?? {})
        : null
    };
  };

  const groups = new Map<RowKey | null, ReviewRow[]>();
  const rows = new Map<string, ReviewRow>();
  const places = new Map<
    string,
    { entity: ReviewRow["entity"]; lineageId: string }
  >();
  const rowAt = (
    entity: ReviewRow["entity"],
    lineageId: string,
    fields: RevisionChange["fields"],
    auto: boolean,
    level: RowKey | null = null
  ) => {
    const key = keyOf(entity, lineageId, level, fields);
    const found = rows.get(key);
    if (found) {
      found.auto &&= auto;
      return found;
    }
    const isLink =
      entity === "toolStep" ||
      entity === "materialStep" ||
      entity === "materialUse";
    const link = isLink ? linkParts(entity, lineageId, level) : null;
    const values =
      valuesOf(key) ??
      Object.fromEntries(
        Object.entries(fields ?? {}).map(([f, v]) => [f, v.after])
      );
    const row: ReviewRow = {
      key,
      entity,
      op: "update",
      name: link
        ? link.name
        : entity === "correctionTrigger"
          ? triggerName(lineageId, fields)
          : rowName(entity, values),
      step: link
        ? stepNumberOf(link.step)
        : entity === "step"
          ? stepNumberOf(rowKey("step", lineageId, level))
          : null,
      stepName: link ? text(valuesOf(link.step)?.name) : null,
      move: null,
      reordered: false,
      position: null,
      auto,
      causedBy: null,
      fields: [],
      refusals: []
    };
    rows.set(key, row);
    places.set(key, { entity, lineageId });
    const group = operationOf(entity, lineageId, fields, level);
    const list = groups.get(group);
    if (list) list.push(row);
    else groups.set(group, [row]);
    return row;
  };

  const parentColumn = (entity: ReviewRow["entity"]) =>
    entity === "material" ? materialColumn : "operationId";
  const unitOf = (
    key: string,
    spec: FieldSpec,
    fields: RevisionChange["fields"],
    side: "before" | "after"
  ) => {
    if (!spec.unit) return null;
    const changed = fields?.[spec.unit];
    if (changed) return changed[side];
    const row = isRowKey(key) ? model.rows.get(key) : undefined;
    if (side === "before" && row) return row.data[spec.unit];
    return valuesOf(key)?.[spec.unit] ?? fields?.[spec.unit]?.after ?? null;
  };
  const addFields = (
    row: ReviewRow,
    fields: RevisionChange["fields"],
    creating: boolean
  ) => {
    const entries = Object.entries(fields ?? {});
    // A new row's parent and place are its group and number.
    const shown = (field: string, after: unknown) => {
      const spec = fieldSpec(row.entity, field);
      return (
        !!spec &&
        !(creating && (spec.show === "operation" || text(after) === null))
      );
    };
    // A unit shows with its number ("2 → 1.75 Hours/Piece"), not again on its own.
    const units = new Set(
      entries
        .filter(([field, { after }]) => shown(field, after))
        .map(([field]) => fieldSpec(row.entity, field)?.unit)
    );
    for (const [field, { before, after }] of entries) {
      const spec = fieldSpec(row.entity, field);
      if (!spec || !shown(field, after) || units.has(field)) continue;
      // A trigger's result past a limit says the limit.
      const step =
        row.entity === "correctionTrigger" && field === "measurementCondition"
          ? triggerStep(places.get(row.key)?.lineageId ?? "", fields)
          : undefined;
      if (step !== undefined) {
        row.fields.push({
          field,
          label: spec.label,
          diff: null,
          before: creating
            ? { type: "empty" }
            : (limitOf(before, step) ??
              reviewValue(ctx, row.entity, field, before)),
          after:
            limitOf(after, step) ?? reviewValue(ctx, row.entity, field, after)
        });
        continue;
      }
      row.fields.push({
        field,
        label: spec.label,
        diff: creating ? null : textDiff(spec, before, after),
        before: creating
          ? { type: "empty" }
          : reviewValue(
              ctx,
              row.entity,
              field,
              before,
              unitOf(row.key, spec, fields, "before")
            ),
        after: reviewValue(
          ctx,
          row.entity,
          field,
          after,
          unitOf(row.key, spec, fields, "after")
        )
      });
    }
  };
  const opValue = (lineageId: unknown): ReviewValue => ({
    type: "operation",
    order: typeof lineageId === "string" ? opOrder(lineageId) : null
  });

  for (let entry of diff) {
    if (entry.auto && entry.op === "delete") continue;
    const entity =
      entry.entity === "workInstruction" ? "operation" : entry.entity;
    const level = levelOf(entry.correctionId);
    // A trigger names its correction by the server's id: the editor's, here.
    const correction = entry.fields?.correction;
    if (entity === "correctionTrigger" && correction) {
      const local = (id: unknown) =>
        typeof id === "string" ? levelLineage(correctionKey(id)) : id;
      entry = {
        ...entry,
        fields: {
          ...entry.fields,
          correction: {
            before: local(correction.before),
            after: local(correction.after)
          }
        }
      };
    }
    const row = rowAt(
      entity,
      entry.lineageId,
      entry.fields,
      !!entry.auto,
      level
    );
    if (entry.op === "create") {
      row.op = "create";
      addFields(row, entry.fields, true);
    } else if (entry.op === "delete") {
      row.op = "delete";
    } else if (entry.op === "update") {
      addFields(row, entry.fields, false);
    } else {
      const fields = entry.fields ?? {};
      const parent = fields[parentColumn(entity)];
      if (entity === "operation" && fields.order && level) {
        // A correction's operations count on their own: told as a reorder.
        row.reordered = true;
        row.position = positionOf(rowKey("operation", entry.lineageId, level));
      } else if (entity === "operation" && fields.order) {
        const label = ctx.labelOf?.(rowKey("operation", entry.lineageId));
        const from = label ? label.before : text(fields.order.before);
        const to = label ? label.after : text(fields.order.after);
        // Renumbered in storage only: it shows the same label as before.
        if (from !== to)
          row.move = {
            from: { type: "operation", order: from },
            to: { type: "operation", order: to }
          };
      } else if (parent) {
        row.move = { from: opValue(parent.before), to: opValue(parent.after) };
      } else {
        row.reordered = true;
        row.position = positionOf(
          rowKey(entity as MethodRowEntity, entry.lineageId, level)
        );
      }
    }
  }

  // A tool or part that moved, or was made, for a step that moved to its
  // operation names the step: the story shows it under the step.
  const movedSteps = new Set<RowKey>();
  for (const entry of diff)
    if (
      entry.entity === "step" &&
      entry.op === "move" &&
      entry.fields?.operationId
    )
      movedSteps.add(rowKey("step", entry.lineageId));
  if (movedSteps.size > 0) {
    for (const [key, row] of rows) {
      const place = places.get(key)!;
      if (place.entity === "toolStep" || place.entity === "materialStep") {
        const { step } = linkParts(place.entity, place.lineageId);
        if (row.auto && movedSteps.has(step)) row.causedBy = step;
        continue;
      }
      if (place.entity !== "tool" && place.entity !== "material") continue;
      if (!row.auto && !row.move) continue;
      const target = rowKey(place.entity, place.lineageId);
      const linkEntity = place.entity === "tool" ? "toolStep" : "materialStep";
      const viaDiff = diff.find(
        (e) =>
          e.entity === linkEntity &&
          e.op === "create" &&
          e.lineageId.split(":")[0] === place.lineageId &&
          movedSteps.has(linkParts(linkEntity, e.lineageId).step)
      );
      const step = viaDiff
        ? linkParts(linkEntity, viaDiff.lineageId).step
        : [...movedSteps].find((s) =>
            (model.links.get(s) ?? []).some((l) => l.target === target)
          );
      if (step) row.causedBy = step;
    }
  }

  for (const refusal of refusals) {
    const entity =
      refusal.entity === "workInstruction" ? "operation" : refusal.entity;
    const level = levelOf(undefined, refusal.level);
    const key = keyOf(entity, refusal.key, level);
    let row = rows.get(key);
    if (!row) {
      row = rowAt(entity, refusal.key, undefined, false, level);
      const saved = isRowKey(key) ? model.rows.get(key) : undefined;
      if (saved && model.created.has(saved.key)) {
        row.op = "create";
        addFields(
          row,
          Object.fromEntries(
            Object.entries(valuesOf(key) ?? {}).map(([f, after]) => [
              f,
              { before: null, after }
            ])
          ),
          true
        );
      } else if (saved && model.deleted.has(saved.key)) {
        row.op = "delete";
      } else if (saved) {
        addFields(
          row,
          Object.fromEntries(
            [...(model.edits.get(saved.key) ?? [])].map(([f, after]) => [
              f,
              { before: saved.data[f] ?? null, after }
            ])
          ),
          false
        );
        const now = model.parent.get(saved.key) ?? null;
        if (model.moved.has(saved.key) && now !== saved.baseParent)
          row.move = {
            from: opValue(saved.baseParent?.slice("operation:".length)),
            to: opValue(now?.slice("operation:".length))
          };
      }
    }
    row.refusals.push(refusal);
  }

  // The routing's operations, the whole method, then each correction with
  // its own operations, each in its order now and as saved.
  const both = (parent: RowKey | null, entity: "operation" | "correction") => [
    ...(model.children.get(groupKey(parent, entity)) ?? EMPTY_KEYS),
    ...(model.baseChildren.get(groupKey(parent, entity)) ?? EMPTY_KEYS)
  ];
  const order = new Set<RowKey | null>([...both(null, "operation"), null]);
  for (const correction of both(null, "correction")) {
    order.add(correction);
    for (const operation of both(correction, "operation")) order.add(operation);
  }
  for (const key of groups.keys()) order.add(key);
  const numbers = correctionNumbers(model);
  return [...order].flatMap((operation) => {
    const list = groups.get(operation);
    if (!list) return [];
    const level = operation
      ? isCorrectionKey(operation)
        ? operation
        : (model.rows.get(operation)?.level ?? null)
      : null;
    const own = level !== null && level === operation;
    const lineageId = operation?.slice("operation:".length);
    return [
      {
        operation,
        order: own
          ? null
          : level && operation
            ? operationLabel(model, operation) || null
            : lineageId
              ? opOrder(lineageId)
              : null,
        name: operation
          ? text(
              own ? valuesOf(operation)?.name : valuesOf(operation)?.description
            )
          : null,
        correction: level
          ? {
              key: level,
              number: numbers.get(level) ?? null,
              name: text(valuesOf(level)?.name)
            }
          : null,
        rows: list
          .filter((row) => !isEmptyRow(row))
          .toSorted((a, b) => ENTITY_RANK[a.entity] - ENTITY_RANK[b.entity])
      }
    ].filter((group) => group.rows.length > 0);
  });
}

/** A row with nothing to tell: an operation renumbered in storage only. */
const isEmptyRow = (row: ReviewRow) =>
  row.op === "update" &&
  !row.move &&
  !row.reordered &&
  row.fields.length === 0 &&
  row.refusals.length === 0;

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type correctionMeasurementConditions,
  type EntityRef,
  type MethodChange,
  type MethodEntity,
  methodRowKey
} from "~/modules/items/items.models";
import {
  canWriteField,
  isWaitingId,
  METHOD_ROOT_TABLES,
  METHOD_ROW_ENTITIES,
  type MethodDocument,
  type MethodRowEntity,
  newTriggerName
} from "~/modules/items/items.utils";
import { valuesEqual } from "~/modules/shared/shared.utils";

// The editor's working state: the saved rows, the user's field edits laid
// over them, and the rows the user created, moved and deleted. Nothing here
// plans or refuses a change: the server does, on preview and on commit.
//
// The model is mutated in place by commands, so an edit costs O(1). Every
// leaf a component reads (one row, one row's edits, one sibling list) is
// replaced, never mutated, so a selector of one key keeps its identity when
// another key changes.

/**
 * What the model holds: the method's rows and, on an item method's routing,
 * its corrections. A correction is a row whose children are its own
 * operations and parts: a level of their own.
 */
export type ModelEntity = MethodRowEntity | "correction";

/**
 * `"{entity}:{lineageId}"`: a row's identity across revisions. A row of a
 * correction's own level is `"{entity}:{correction}/{lineageId}"`: a
 * correction's lineages may equal the routing's. A correction is
 * `"correction:{id}"`.
 */
export type RowKey = `${ModelEntity}:${string}`;
export const rowKey = (
  entity: ModelEntity,
  lineageId: string,
  level: RowKey | null = null
): RowKey =>
  level
    ? `${entity}:${levelLineage(level)}/${lineageId}`
    : `${entity}:${lineageId}`;

/** A correction's own id (or, for a new one, the ref its create carries). */
export const levelLineage = (level: RowKey) =>
  level.slice("correction:".length);

export const isCorrectionKey = (key: RowKey | null | undefined): boolean =>
  !!key && key.startsWith("correction:");

/** The method itself or a correction: what an operation, or a part on no operation, sits under. */
export const isLevelRoot = (key: RowKey | null | undefined): boolean =>
  !key || isCorrectionKey(key);

export type Row = {
  key: RowKey;
  entity: ModelEntity;
  /** The correction whose own rows hold it; null for the routing and for a correction. */
  level: RowKey | null;
  lineageId: string;
  /** null for a row the editor created. */
  id: string | null;
  /** The saved values; for a created row, the values it was created with. */
  data: Readonly<Record<string, unknown>>;
  /** The parent in the saved method, or the one a created row was created under. */
  baseParent: RowKey | null;
};

/** A step's link to a tool or a part of its operation. */
export type LinkEntity = "toolStep" | "materialStep";
export type StepLink = {
  readonly entity: LinkEntity;
  /** The operation's `tool:` or `material:` row. */
  readonly target: RowKey;
  /** A part link's quantity, null for the line's whole quantity. Always null for a tool. */
  readonly quantity: number | null;
};

/** A result a step can record that may start a correction. */
export type StepResult = {
  /** A List option, or the Inspection fail; null for a Measurement. */
  readonly listValue: string | null;
  readonly measurementCondition:
    | (typeof correctionMeasurementConditions)[number]
    | null;
};

/** A routing step's result that starts a correction. */
export type Trigger = StepResult & {
  /** The saved trigger's id; null for one the editor made. */
  readonly id: string | null;
  /** The `correction:` row. */
  readonly correction: RowKey;
};

/**
 * A part inside a kit line, used at a step: a kit's parts are used where their
 * steps are, not where the kit is issued. One per kit line and item at a step.
 */
export type KitUse = {
  /** The kit line's `material:` row. */
  readonly kit: RowKey;
  readonly itemId: string;
  readonly quantity: number;
};

/** The rows of one entity under one parent (`null`: the method itself; a correction: its own level). */
type Group = `${RowKey | ""}>${ModelEntity}`;
export const groupKey = (parent: RowKey | null, entity: ModelEntity): Group =>
  `${parent ?? ""}>${entity}`;

export type MethodModel = {
  root: MethodDocument["root"];
  rows: Map<RowKey, Row>;
  /** Each row's parent now. */
  parent: Map<RowKey, RowKey | null>;
  /** Sibling keys in order. A deleted row leaves its list; its children stay, unreachable. */
  children: Map<Group, readonly RowKey[]>;
  /** The lists as saved: the arrays are never mutated, so this is a copy of the first map. */
  baseChildren: ReadonlyMap<Group, readonly RowKey[]>;
  /** Each step's links. A list is replaced, never mutated; a step with none has no entry. */
  links: Map<RowKey, readonly StepLink[]>;
  /** The links as saved: a copy of the first map. */
  baseLinks: ReadonlyMap<RowKey, readonly StepLink[]>;
  /** Each step's kit points of use. A list is replaced, never mutated; a step with none has no entry. */
  uses: Map<RowKey, readonly KitUse[]>;
  /** The points of use as saved: a copy of the first map. */
  baseUses: ReadonlyMap<RowKey, readonly KitUse[]>;
  /** Each routing step's results that start a correction. A list is replaced, never mutated; a step with none has no entry. */
  triggers: Map<RowKey, readonly Trigger[]>;
  /** The triggers as saved: a copy of the first map. */
  baseTriggers: ReadonlyMap<RowKey, readonly Trigger[]>;
  /** Only fields whose value differs from `row.data`. */
  edits: Map<RowKey, ReadonlyMap<string, unknown>>;
  created: Set<RowKey>;
  moved: Set<RowKey>;
  deleted: Set<RowKey>;
  /** A restored draft's changes the model does not hold (a link, point of use or row gone from the method): sent as they are, for the server to judge. */
  extra: readonly MethodChange[];
  /** A restored draft's `baseValues`: they win over the document's, so a resumed draft keeps the base it was made on. */
  baseValues: Readonly<Record<string, unknown>>;
};

export const EMPTY_KEYS: readonly RowKey[] = Object.freeze([]);
export const EMPTY_LINKS: readonly StepLink[] = Object.freeze([]);
export const EMPTY_USES: readonly KitUse[] = Object.freeze([]);
export const EMPTY_TRIGGERS: readonly Trigger[] = Object.freeze([]);

const PARENT_ENTITY: Record<MethodRowEntity, "operation" | "step" | null> = {
  operation: null,
  material: "operation",
  step: "operation",
  tool: "operation",
  parameter: "operation",
  slide: "step"
};

/** The server computes these from a position; tools and parameters have no order. */
const ORDER_COLUMN: Partial<Record<ModelEntity, string>> = {
  operation: "order",
  material: "order",
  step: "sortOrder",
  slide: "sortOrder",
  correction: "order"
};

export const MOVABLE_ENTITIES = [
  "operation",
  "step",
  "material",
  "tool"
] as const;
export type MovableEntity = (typeof MOVABLE_ENTITIES)[number];
const isMovable = (entity: ModelEntity): entity is MovableEntity =>
  (MOVABLE_ENTITIES as readonly string[]).includes(entity);

const isRowEntity = (entity: MethodEntity): entity is MethodRowEntity =>
  (METHOD_ROW_ENTITIES as readonly string[]).includes(entity);

/** A correction's values as the model holds them: the operation it goes back to by its `operation:` key. */
export type CorrectionValues = {
  name: string;
  description: string | null;
  returnTo: "Re-inspect" | "Continue" | "Earlier Operation";
  /** A routing `operation:` key; null unless it goes back to an earlier operation. */
  targetOperation: RowKey | null;
  /** The `step:` key the repeated operation starts at; null for its first step. */
  targetStep: RowKey | null;
  maxAttempts: number | null;
  order: number;
};

/**
 * PURE. The model of a saved method with no changes. `levels` holds each
 * correction's own document by correction id (an item method's routing only):
 * its rows are the correction's children, keyed apart from the routing's.
 */
export function buildModel(
  doc: MethodDocument,
  levels?: ReadonlyMap<string, MethodDocument>
): MethodModel {
  const rows = new Map<RowKey, Row>();
  const parent = new Map<RowKey, RowKey | null>();
  const lists = new Map<Group, RowKey[]>();
  // Row ids are unique across levels: one map serves them all.
  const keyOfId = {
    operation: new Map<string, RowKey>(),
    step: new Map<string, RowKey>(),
    tool: new Map<string, RowKey>(),
    material: new Map<string, RowKey>()
  };
  const materialParent = METHOD_ROOT_TABLES[doc.root.type].materialOperation;
  const add = (row: Row, up: RowKey | null) => {
    rows.set(row.key, row);
    parent.set(row.key, up);
    const group = groupKey(up, row.entity);
    const list = lists.get(group);
    if (list) list.push(row.key);
    else lists.set(group, [row.key]);
  };
  const links = new Map<RowKey, StepLink[]>();
  const uses = new Map<RowKey, KitUse[]>();

  const addLevel = (level: MethodDocument, root: RowKey | null) => {
    // METHOD_ROW_ENTITIES lists operations and steps before their children.
    for (const entity of METHOD_ROW_ENTITIES) {
      const parentEntity = PARENT_ENTITY[entity];
      const parentField =
        entity === "material"
          ? materialParent
          : entity === "slide"
            ? "stepId"
            : "operationId";
      for (const data of level.rows[entity]) {
        const key = rowKey(entity, data.lineageId, root);
        const up = parentEntity
          ? (keyOfId[parentEntity].get(data[parentField] as string) ?? root)
          : root;
        if (entity in keyOfId)
          keyOfId[entity as keyof typeof keyOfId].set(data.id, key);
        add(
          {
            key,
            entity,
            level: root,
            lineageId: data.lineageId,
            id: data.id,
            data,
            baseParent: up
          },
          up
        );
      }
    }

    const addLink = (
      stepId: string,
      entity: LinkEntity,
      target: RowKey | undefined,
      quantity: number | null
    ) => {
      const step = keyOfId.step.get(stepId);
      if (!step || !target) return;
      const link = { entity, target, quantity };
      const list = links.get(step);
      if (list) list.push(link);
      else links.set(step, [link]);
    };
    for (const l of level.toolSteps)
      addLink(l.stepId, "toolStep", keyOfId.tool.get(l.toolId), null);
    for (const l of level.materialSteps)
      addLink(
        l.stepId,
        "materialStep",
        keyOfId.material.get(l.materialId),
        l.quantity
      );
    for (const u of level.materialUses) {
      const step = keyOfId.step.get(u.stepId);
      const kit = keyOfId.material.get(u.kitMaterialId);
      if (!step || !kit) continue;
      const use = { kit, itemId: u.itemId, quantity: Number(u.quantity) };
      const list = uses.get(step);
      if (list) list.push(use);
      else uses.set(step, [use]);
    }
  };

  addLevel(doc, null);
  const corrections = doc.correctionRows?.correction ?? [];
  for (const c of corrections) {
    const key = rowKey("correction", c.id);
    const data: CorrectionValues & { id: string } = {
      id: c.id,
      name: c.name,
      description: c.description,
      returnTo: c.returnTo,
      targetOperation: c.targetMethodOperationId
        ? (keyOfId.operation.get(c.targetMethodOperationId) ?? null)
        : null,
      targetStep: c.targetMethodOperationStepId
        ? (keyOfId.step.get(c.targetMethodOperationStepId) ?? null)
        : null,
      maxAttempts: c.maxAttempts,
      order: Number(c.order)
    };
    add(
      {
        key,
        entity: "correction",
        level: null,
        lineageId: c.id,
        id: c.id,
        data,
        baseParent: null
      },
      null
    );
    const own = levels?.get(c.id);
    if (own) addLevel(own, key);
  }

  for (const list of lists.values()) {
    const first = list[0] === undefined ? undefined : rows.get(list[0]);
    const column = first && ORDER_COLUMN[first.entity];
    if (!column) continue;
    // A key with no row has no place of its own: it sorts by id alone.
    const at = (key: RowKey) => rows.get(key)?.data;
    list.sort(
      (a, b) =>
        Number(at(a)?.[column]) - Number(at(b)?.[column]) ||
        String(at(a)?.id).localeCompare(String(at(b)?.id))
    );
  }
  const children = new Map<Group, readonly RowKey[]>(lists);
  const stepLinks = new Map<RowKey, readonly StepLink[]>(links);
  const stepUses = new Map<RowKey, readonly KitUse[]>(uses);

  const triggers = new Map<RowKey, Trigger[]>();
  for (const t of doc.correctionRows?.correctionTrigger ?? []) {
    const step = keyOfId.step.get(t.methodOperationStepId);
    if (!step) continue;
    const trigger: Trigger = {
      id: t.id,
      listValue: t.listValue,
      measurementCondition: t.measurementCondition,
      correction: rowKey("correction", t.methodCorrectionId)
    };
    const list = triggers.get(step);
    if (list) list.push(trigger);
    else triggers.set(step, [trigger]);
  }
  const stepTriggers = new Map<RowKey, readonly Trigger[]>(triggers);

  return {
    root: doc.root,
    rows,
    parent,
    children,
    baseChildren: new Map(children),
    links: stepLinks,
    baseLinks: new Map(stepLinks),
    uses: stepUses,
    baseUses: new Map(stepUses),
    triggers: stepTriggers,
    baseTriggers: new Map(stepTriggers),
    edits: new Map(),
    created: new Set(),
    moved: new Set(),
    deleted: new Set(),
    extra: [],
    baseValues: {}
  };
}

// -----------------------------------------------------------------------------
// Commands: each records the slots it wrote, so undo writes the old values
// back and redo the new ones. One user action is one command.
// -----------------------------------------------------------------------------

const ABSENT = Symbol("absent");
type Slot = Map<unknown, unknown> | Set<unknown>;
type Patch = { slot: Slot; key: unknown; before: unknown; after: unknown };
export type Command = readonly Patch[];

const read = (slot: Slot, key: unknown) =>
  !slot.has(key) ? ABSENT : slot instanceof Set ? true : slot.get(key);
const put = (slot: Slot, key: unknown, value: unknown) => {
  if (value === ABSENT) slot.delete(key);
  else if (slot instanceof Set) slot.add(key);
  else slot.set(key, value);
};

class Recorder {
  readonly patches: Patch[] = [];
  set<K, V>(slot: Map<K, V>, key: K, value: V | typeof ABSENT) {
    this.write(slot as Slot, key, value);
  }
  flag<K>(slot: Set<K>, key: K, on: boolean) {
    this.write(slot as Slot, key, on ? true : ABSENT);
  }
  private write(slot: Slot, key: unknown, after: unknown) {
    const before = read(slot, key);
    if (before === after) return;
    this.patches.push({ slot, key, before, after });
    put(slot, key, after);
  }
}

export function undoCommand(command: Command) {
  for (let i = command.length - 1; i >= 0; i--) {
    const p = command[i]!;
    put(p.slot, p.key, p.before);
  }
}

export function redoCommand(command: Command) {
  for (const p of command) put(p.slot, p.key, p.after);
}

const done = (tx: Recorder): Command | null =>
  tx.patches.length > 0 ? tx.patches : null;

/** Where a row goes among its new siblings: after a key, first (`null`) or last (`undefined`). */
export type After = RowKey | null | undefined;

function place(
  tx: Recorder,
  m: MethodModel,
  key: RowKey,
  entity: ModelEntity,
  parent: RowKey | null,
  after: After
) {
  const group = groupKey(parent, entity);
  const list = m.children.get(group) ?? EMPTY_KEYS;
  const found = after ? list.indexOf(after) : -1;
  const at =
    after === null
      ? 0
      : after === undefined || found < 0
        ? list.length
        : found + 1;
  tx.set(m.children, group, [...list.slice(0, at), key, ...list.slice(at)]);
  tx.set(m.parent, key, parent);
}

function unplace(tx: Recorder, m: MethodModel, key: RowKey) {
  const group = groupKey(m.parent.get(key) ?? null, m.rows.get(key)!.entity);
  const list = m.children.get(group) ?? EMPTY_KEYS;
  tx.set(
    m.children,
    group,
    list.filter((k) => k !== key)
  );
}

const parentFits = (entity: ModelEntity, parent: RowKey | null) => {
  if (entity === "correction") return parent === null;
  const want = PARENT_ENTITY[entity];
  if (isLevelRoot(parent)) return want === null || entity === "material";
  return want !== null && parent!.startsWith(`${want}:`);
};

/** The level a row under `parent` belongs to: the routing (null) or a correction. */
export function levelOf(m: MethodModel, parent: RowKey | null): RowKey | null {
  if (!parent) return null;
  if (isCorrectionKey(parent)) return parent;
  return m.rows.get(parent)?.level ?? null;
}

/** A row's key once created under `parent`. */
export const newRowKey = (
  m: MethodModel,
  entity: ModelEntity,
  parent: RowKey | null,
  lineageId: string
): RowKey =>
  rowKey(
    entity,
    lineageId,
    entity === "correction" ? null : levelOf(m, parent)
  );

/**
 * A correction a waiting request makes, or a row of its own: it takes no
 * change until it is approved. A change names a correction by its id, and the
 * approval that saves it gives it that id.
 */
export function isLocked(m: MethodModel, key: RowKey | null): boolean {
  const row = key ? m.rows.get(key) : undefined;
  if (!row) return false;
  const correction = row.entity === "correction" ? row.key : row.level;
  return !!correction && isWaitingId(m.rows.get(correction)?.id);
}

/** Whether a waiting request makes a correction: the method then takes no copy, which would replace it. */
export const hasWaitingCorrection = (m: MethodModel): boolean =>
  (m.children.get(groupKey(null, "correction")) ?? EMPTY_KEYS).some((key) =>
    isLocked(m, key)
  );

/** One command for one or more fields of one row. A value equal to the saved one drops the edit. */
export function setFields(
  m: MethodModel,
  key: RowKey,
  fields: Readonly<Record<string, unknown>>
): Command | null {
  const row = m.rows.get(key);
  if (!row || isLocked(m, key)) return null;
  const current = m.edits.get(key);
  const next = new Map(current);
  for (const [field, value] of Object.entries(fields)) {
    if (valuesEqual(row.data[field] ?? null, value ?? null)) next.delete(field);
    else next.set(field, value);
  }
  const same =
    next.size === (current?.size ?? 0) &&
    [...next].every(
      ([f, v]) => current!.has(f) && valuesEqual(current!.get(f), v)
    );
  if (same) return null;
  const tx = new Recorder();
  tx.set(m.edits, key, next.size > 0 ? next : ABSENT);
  return tx.patches;
}

export type CreateInput = {
  entity: ModelEntity;
  parent: RowKey | null;
  after?: After;
  fields: Readonly<Record<string, unknown>>;
};

export function createRow(
  m: MethodModel,
  { entity, parent, after, fields }: CreateInput,
  lineageId: string
): Command | null {
  const key = newRowKey(m, entity, parent, lineageId);
  if (m.rows.has(key) || !parentFits(entity, parent)) return null;
  if (parent && (!m.rows.has(parent) || isGone(m, parent))) return null;
  if (isLocked(m, parent)) return null;
  const tx = new Recorder();
  insertRow(tx, m, { entity, parent, after, fields }, lineageId);
  return tx.patches;
}

function insertRow(
  tx: Recorder,
  m: MethodModel,
  { entity, parent, after, fields }: CreateInput,
  lineageId: string
): RowKey {
  const key = newRowKey(m, entity, parent, lineageId);
  tx.set(m.rows, key, {
    key,
    entity,
    level: entity === "correction" ? null : levelOf(m, parent),
    lineageId,
    id: null,
    data: fields,
    baseParent: parent
  });
  tx.flag(m.created, key, true);
  place(tx, m, key, entity, parent, after);
  return key;
}

function moveOne(
  tx: Recorder,
  m: MethodModel,
  key: RowKey,
  parent: RowKey | null,
  after: After
) {
  unplace(tx, m, key);
  place(
    tx,
    m,
    key,
    m.rows.get(key)!.entity,
    parent,
    after === key ? undefined : after
  );
  if (!m.created.has(key)) tx.flag(m.moved, key, true);
}

/** A user's move, as the server will save it: `newLineageId` names a tool a moved step takes with it. */
export type Carry = { newLineageId: () => string };

/**
 * Moves rows, in the order given, to an operation (`to`; `undefined` keeps
 * each row's parent, `null` takes a part off every operation) and after
 * `after` among the siblings of `after`'s entity; rows of other entities go
 * last. Each later row goes after the one before it.
 *
 * With `carry`, the move also does what the server does with it, so the
 * editor shows the method it will save: a step that changes operation takes
 * the parts and tools only its moving steps use, links to the new operation's
 * tool of the same item, and leaves a part it shares with a step that stays
 * (its link goes); a part or tool that changes operation leaves the steps not
 * on its new one. Without it (a draft replayed), only the rows named move.
 */
export function moveRows(
  m: MethodModel,
  keys: readonly RowKey[],
  { to, after }: { to?: RowKey | null; after?: After },
  carry?: Carry
): Command | null {
  const tx = new Recorder();
  const cursor = new Map<MethodRowEntity, After>();
  const steps: RowKey[] = [];
  const left: RowKey[] = [];
  for (const key of keys) {
    const row = m.rows.get(key);
    if (!row || !isMovable(row.entity) || isGone(m, key)) continue;
    if (isLocked(m, key)) continue;
    const from = m.parent.get(key) ?? null;
    // `null` is off every operation: the row's own level.
    const target = to === null ? row.level : to;
    const parent =
      target === undefined || row.entity === "operation" ? from : target;
    if (!parentFits(row.entity, parent)) continue;
    // A row stays on its level: the routing's or its correction's.
    if (levelOf(m, parent) !== row.level) continue;
    if (parent && (!m.rows.has(parent) || isGone(m, parent))) continue;
    const anchor = cursor.has(row.entity)
      ? cursor.get(row.entity)
      : after === null || (after && after.startsWith(`${row.entity}:`))
        ? after
        : undefined;
    moveOne(tx, m, key, parent, anchor);
    cursor.set(row.entity, key);
    if (!carry || parent === from) continue;
    if (row.entity === "step") steps.push(key);
    else if (row.entity !== "operation") left.push(key);
  }
  // After every row has moved, so a part or tool keeps a step that moved with
  // it, whatever the order, and a part shared by two moving steps goes once.
  for (const key of left) leaveSteps(tx, m, key);
  if (carry) for (const step of steps) takeLinked(tx, m, step, carry);
  return done(tx);
}

/** The live steps linked to a tool or part. */
function stepsLinkedTo(m: MethodModel, target: RowKey): RowKey[] {
  const steps: RowKey[] = [];
  for (const [step, list] of m.links)
    if (!isGone(m, step) && list.some((l) => l.target === target))
      steps.push(step);
  return steps;
}

/**
 * PURE. Each part linked to a step on another operation than its own, or with
 * none: its first such step and that step's operation. The commit refuses such a part
 * (`part_off_operation`), so the editor offers to move it there.
 */
export function partsOffOperation(
  m: MethodModel
): Map<RowKey, { operation: RowKey; step: RowKey }> {
  const off = new Map<RowKey, { operation: RowKey; step: RowKey }>();
  for (const [step, list] of m.links) {
    if (isGone(m, step)) continue;
    const operation = m.parent.get(step) ?? null;
    if (!operation) continue;
    for (const link of list) {
      if (link.entity !== "materialStep" || isGone(m, link.target)) continue;
      if (off.has(link.target)) continue;
      if ((m.parent.get(link.target) ?? null) !== operation)
        off.set(link.target, { operation, step });
    }
  }
  return off;
}

function linkIn(tx: Recorder, m: MethodModel, step: RowKey, link: StepLink) {
  const list = m.links.get(step) ?? EMPTY_LINKS;
  const i = list.findIndex((l) => sameLink(l, link));
  if (i >= 0 && list[i]!.quantity === link.quantity) return;
  tx.set(
    m.links,
    step,
    i < 0 ? [...list, link] : list.map((l, j) => (j === i ? link : l))
  );
}

function unlinkIn(tx: Recorder, m: MethodModel, step: RowKey, target: RowKey) {
  const list = m.links.get(step) ?? EMPTY_LINKS;
  const next = list.filter((l) => l.target !== target);
  if (next.length < list.length)
    tx.set(m.links, step, next.length > 0 ? next : ABSENT);
}

/** A part or tool now on another operation stays linked only to steps of its own operation. */
function leaveSteps(tx: Recorder, m: MethodModel, target: RowKey) {
  const parent = m.parent.get(target) ?? null;
  for (const step of stepsLinkedTo(m, target))
    if (m.parent.get(step) !== parent) unlinkIn(tx, m, step, target);
}

/** A step on a new operation takes its tools and parts, as the server's commit does. */
function takeLinked(tx: Recorder, m: MethodModel, step: RowKey, carry: Carry) {
  const operation = m.parent.get(step) ?? null;
  if (!operation) return;
  for (const link of m.links.get(step) ?? EMPTY_LINKS) {
    const { target } = link;
    if (isGone(m, target) || m.parent.get(target) === operation) continue;
    if (link.entity === "materialStep") {
      const shared = stepsLinkedTo(m, target).some(
        (s) => m.parent.get(s) !== operation
      );
      // The server refuses to split a part between operations.
      if (shared) unlinkIn(tx, m, step, target);
      else moveOne(tx, m, target, operation, undefined);
      continue;
    }
    // A tool is the new operation's tool of the same item; else the tool
    // itself when only moving steps use it, so it keeps its history; else a
    // copy, and the old one goes when no step uses it.
    const values = rowValues(m.rows.get(target)!, m.edits.get(target));
    const twin = (
      m.children.get(groupKey(operation, "tool")) ?? EMPTY_KEYS
    ).find(
      (k) => rowValues(m.rows.get(k)!, m.edits.get(k)).toolId === values.toolId
    );
    const shared = stepsLinkedTo(m, target).some(
      (s) => m.parent.get(s) !== operation
    );
    if (!twin && !shared) {
      moveOne(tx, m, target, operation, undefined);
      continue;
    }
    const next =
      twin ??
      insertRow(
        tx,
        m,
        {
          entity: "tool",
          parent: operation,
          fields: { toolId: values.toolId, quantity: values.quantity }
        },
        carry.newLineageId()
      );
    unlinkIn(tx, m, step, target);
    linkIn(tx, m, step, { entity: "toolStep", target: next, quantity: null });
    if (stepsLinkedTo(m, target).length === 0) {
      unplace(tx, m, target);
      tx.flag(m.deleted, target, true);
    }
  }
}

/** Where a dragged part or tool lands. */
export type RowPlace = {
  /** The operation; `null`, the whole method (a part only). */
  to: RowKey | null;
  /** A step of `to` to link it to; `null` to link it to none. */
  step: RowKey | null;
  /** The step it was listed under: that link moves to `step`, with its quantity. */
  from: RowKey | null;
  /** Its place among `to`'s parts; `false` keeps its place, or last on a new operation. */
  after: After | false;
};

/**
 * One command that puts a part or tool on an operation and under one of its
 * steps, or under none (every link goes). A move to another operation leaves
 * the old one's steps, as `moveRows` with `carry` does.
 */
export function placeRow(
  m: MethodModel,
  key: RowKey,
  { to: toPlace, step, from, after }: RowPlace
): Command | null {
  let to = toPlace;
  const row = m.rows.get(key);
  if (!row || (row.entity !== "material" && row.entity !== "tool")) return null;
  // No operation, on a correction: that correction's own parts.
  to = to === null ? row.level : to;
  if (isGone(m, key) || !parentFits(row.entity, to)) return null;
  if (isLocked(m, key)) return null;
  if (levelOf(m, to) !== row.level) return null;
  if (to && (!m.rows.has(to) || isGone(m, to))) return null;
  if (step && (isGone(m, step) || m.parent.get(step) !== to)) return null;
  // Read before the move takes the part off its old steps.
  const quantity = from
    ? ((m.links.get(from) ?? EMPTY_LINKS).find((l) => l.target === key)
        ?.quantity ?? null)
    : null;
  const tx = new Recorder();
  const was = m.parent.get(key) ?? null;
  const ordered = row.entity === "material" && after !== false;
  if (to !== was || ordered) {
    moveOne(tx, m, key, to, after === false ? undefined : after);
    if (to !== was) leaveSteps(tx, m, key);
  }
  if (step === null) {
    for (const s of stepsLinkedTo(m, key)) unlinkIn(tx, m, s, key);
  } else if (step !== from) {
    if (from) unlinkIn(tx, m, from, key);
    linkIn(tx, m, step, {
      entity: row.entity === "tool" ? "toolStep" : "materialStep",
      target: key,
      quantity: row.entity === "tool" ? null : quantity
    });
  }
  return done(tx);
}

/**
 * PURE. An operation's parts or tools listed under one of its steps (`step`)
 * or under the operation itself (`null`), in the operation's order. One is
 * listed under the first of its steps it links to; one linked to none of them
 * is listed under the operation.
 */
export function rowsListedUnder(
  m: MethodModel,
  operation: RowKey,
  step: RowKey | null,
  entity: "material" | "tool"
): RowKey[] {
  const first = new Map<RowKey, RowKey>();
  for (const s of m.children.get(groupKey(operation, "step")) ?? EMPTY_KEYS)
    for (const link of m.links.get(s) ?? EMPTY_LINKS)
      if (!first.has(link.target)) first.set(link.target, s);
  return (m.children.get(groupKey(operation, entity)) ?? EMPTY_KEYS).filter(
    (key) => (first.get(key) ?? null) === step
  );
}

/**
 * PURE. An operation's parts and tools listed together under one of its steps
 * (`step`) or under the operation (`null`): one list on one order, the `order`
 * both carry (edits included). A row with no order yet (a tool saved before
 * tools had one, or a new row) keeps its place after those that have one.
 */
export function listedRows(
  m: MethodModel,
  operation: RowKey,
  step: RowKey | null
): RowKey[] {
  return sortListed(m, [
    ...rowsListedUnder(m, operation, step, "material"),
    ...rowsListedUnder(m, operation, step, "tool")
  ]);
}

function sortListed(
  m: MethodModel,
  rows: readonly RowKey[],
  saved?: RowKey
): RowKey[] {
  const numbers = listedNumbers(m, rows, saved);
  return rows
    .map((key, i) => ({ key, i, n: numbers.get(key)! }))
    .sort((a, b) => a.n - b.n || a.i - b.i)
    .map((r) => r.key);
}

/**
 * Each row's order; one with none is numbered after the highest, in turn.
 * `saved` reads that row's saved order, without its edit.
 */
function listedNumbers(
  m: MethodModel,
  rows: readonly RowKey[],
  saved?: RowKey
): Map<RowKey, number> {
  const numbers = new Map<RowKey, number>();
  let high = 0;
  const missing: RowKey[] = [];
  for (const key of rows) {
    const row = m.rows.get(key)!;
    const value =
      key === saved ? row.data.order : rowValues(row, m.edits.get(key)).order;
    const n = value == null || value === "" ? Number.NaN : Number(value);
    if (Number.isFinite(n)) {
      numbers.set(key, n);
      high = Math.max(high, n);
    } else missing.push(key);
  }
  for (const key of missing) numbers.set(key, ++high);
  return numbers;
}

/**
 * PURE. The order that puts `key` at `at` in the list of `operation`'s parts
 * and tools under `step`: beside one of them, or last. Halfway between its new
 * neighbours, so no other row's order changes. Null when it would not move.
 */
export function listedOrderAt(
  m: MethodModel,
  key: RowKey,
  operation: RowKey,
  step: RowKey | null,
  at: { side: "before" | "after"; of: RowKey } | "last"
): number | null {
  const shown = listedRows(m, operation, step);
  const rest = shown.filter((k) => k !== key);
  const index =
    at === "last"
      ? rest.length
      : rest.indexOf(at.of) + (at.side === "after" ? 1 : 0);
  if (at !== "last" && rest.indexOf(at.of) === -1) return null;
  const placed = [...rest.slice(0, index), key, ...rest.slice(index)];
  if (placed.length === shown.length && placed.every((k, i) => k === shown[i]))
    return null;
  // Back where its saved order puts it: the saved order, so no edit is left.
  const saved = m.rows.get(key)!.data.order;
  if (
    saved != null &&
    !m.created.has(key) &&
    sortListed(m, [...rest, key], key).every((k, i) => k === placed[i])
  )
    return Number(saved);
  const numbers = listedNumbers(m, rest);
  const prev = index > 0 ? numbers.get(rest[index - 1]!)! : null;
  const next = index < rest.length ? numbers.get(rest[index]!)! : null;
  if (prev !== null && next !== null) return (prev + next) / 2;
  if (prev !== null) return prev + 1;
  if (next !== null) return next - 1;
  return 1;
}

/** A part's or tool's only edit is its order. */
const onlyReordered = (m: MethodModel, key: RowKey) => {
  const edits = m.edits.get(key);
  const row = m.rows.get(key);
  return (
    !!edits &&
    edits.size === 1 &&
    edits.has("order") &&
    (row?.entity === "material" || row?.entity === "tool")
  );
};

/**
 * Its order puts it somewhere else in the list it is in than its saved order
 * would. A new order that leaves it in place is no change to show.
 */
const placeChanged = (m: MethodModel, key: RowKey) => {
  const operation = m.parent.get(key);
  if (!operation || m.rows.get(operation)?.entity !== "operation") return true;
  const steps = m.children.get(groupKey(operation, "step")) ?? EMPTY_KEYS;
  const list = [null, ...steps]
    .map((step) => listedRows(m, operation, step))
    .find((rows) => rows.includes(key));
  if (!list) return true;
  return sortListed(m, list, key).some((k, i) => k !== list[i]);
};

/** Where a dragged row is dropped among its new siblings. */
export type DropAt =
  | "first"
  | "last"
  | { readonly side: "before" | "after"; readonly of: RowKey };

/**
 * PURE. The `after` that puts `key` at `at` among `siblings` (its new
 * parent's list, which holds it when the parent does not change), for
 * `moveRows`. `false` when the row would stay where it is, or `at` names a row
 * not in the list.
 */
export function afterForDrop(
  siblings: readonly RowKey[],
  key: RowKey,
  at: DropAt
): After | false {
  const others = siblings.filter((k) => k !== key);
  let index: number;
  if (at === "first") index = 0;
  else if (at === "last") index = others.length;
  else {
    const found = others.indexOf(at.of);
    if (found < 0) return false;
    index = at.side === "before" ? found : found + 1;
  }
  if (siblings.indexOf(key) === index) return false;
  return index === 0 ? null : others[index - 1]!;
}

/** Deletes rows; their children go with them. On an item method an operation's parts stay, on no operation, as the server keeps them. */
export function deleteRows(
  m: MethodModel,
  keys: readonly RowKey[]
): Command | null {
  const tx = new Recorder();
  for (const key of keys) if (!isLocked(m, key)) deleteIn(tx, m, key);
  return done(tx);
}

function deleteIn(tx: Recorder, m: MethodModel, key: RowKey) {
  if (!m.rows.has(key) || isGone(m, key)) return;
  if (m.root.type === "make" && key.startsWith("operation:")) {
    const level = m.rows.get(key)!.level;
    for (const material of m.children.get(groupKey(key, "material")) ??
      EMPTY_KEYS) {
      unplace(tx, m, material);
      place(tx, m, material, "material", level, undefined);
      if (!m.created.has(material)) tx.flag(m.moved, material, true);
    }
  }
  unplace(tx, m, key);
  tx.flag(m.deleted, key, true);
}

/** A step's key names it in inspection results: a copy starts without one. A correction's order is set apart. */
const NOT_COPIED: Partial<Record<ModelEntity, ReadonlySet<string>>> = {
  step: new Set(["key"]),
  correction: new Set(["id", "order"])
};

/**
 * Copies a row right after itself under the same parent, in one command. An
 * operation's copy takes copies of its steps, parts, tools and parameters; a
 * step's, of its slides. Each copied step keeps its links, pointed at the
 * copies when the parts and tools were copied with it. A part or tool copied
 * where it is listed under a step (`listedUnder`) is linked to that step, so
 * the copy is listed right under it. A correction's copy takes its own
 * operations and parts, not its triggers (a result starts one correction), and
 * the name `copyName` gives it.
 */
export function duplicateRow(
  m: MethodModel,
  key: RowKey,
  newLineageId: () => string,
  listedUnder: RowKey | null = null,
  copyName: (name: string) => string = (name) => name
): Command | null {
  if (!m.rows.has(key) || isGone(m, key)) return null;
  // The copy of a waiting correction is a new one of the user's own.
  if (isLocked(m, key) && !isCorrectionKey(key)) return null;
  const tx = new Recorder();
  const copies = new Map<RowKey, RowKey>();

  const copyOne = (from: RowKey, parent: RowKey | null, after: After) => {
    const row = m.rows.get(from)!;
    const skip = NOT_COPIED[row.entity];
    const fields: Record<string, unknown> = Object.fromEntries(
      Object.entries(rowValues(row, m.edits.get(from))).filter(
        ([field, value]) =>
          value !== undefined &&
          !skip?.has(field) &&
          (row.entity === "correction" ||
            canWriteField(m.root.type, row.entity, field))
      )
    );
    if (row.entity === "correction") {
      fields.name = copyName(String(fields.name ?? ""));
      fields.order = nextCorrectionOrder(m);
    }
    const copy = insertRow(
      tx,
      m,
      { entity: row.entity, parent, after, fields },
      newLineageId()
    );
    copies.set(from, copy);
    const childEntities =
      row.entity === "correction"
        ? (["operation", "material"] as const)
        : row.entity === "operation"
          ? (["material", "tool", "parameter", "step"] as const)
          : row.entity === "step"
            ? (["slide"] as const)
            : [];
    for (const entity of childEntities)
      for (const child of m.children.get(groupKey(from, entity)) ?? EMPTY_KEYS)
        if (!isGone(m, child)) copyOne(child, copy, undefined);
    return copy;
  };

  const copy = copyOne(key, m.parent.get(key) ?? null, key);
  const link = listedUnder
    ? (m.links.get(listedUnder) ?? EMPTY_LINKS).find((l) => l.target === key)
    : undefined;
  if (listedUnder && link)
    linkIn(tx, m, listedUnder, { ...link, target: copy });
  for (const [from, copy] of copies) {
    const links = m.links.get(from);
    if (!links || !copy.startsWith("step:")) continue;
    for (const link of links)
      if (!isGone(m, link.target))
        linkIn(tx, m, copy, {
          ...link,
          target: copies.get(link.target) ?? link.target
        });
  }
  return done(tx);
}

/** What a copy from another method replaces: its parts, its operations (with their corrections), or both. */
export type ReplaceParts = { billOfMaterial: boolean; billOfProcess: boolean };

/** PURE. A method's live operations and parts, on an operation or none: what a replace counts. Corrections' own rows are not counted. */
export function methodSize(m: MethodModel): {
  operations: number;
  parts: number;
} {
  const live = (list: readonly RowKey[] | undefined) =>
    (list ?? EMPTY_KEYS).filter((key) => !isGone(m, key));
  const operations = live(m.children.get(groupKey(null, "operation")));
  return {
    operations: operations.length,
    parts:
      live(m.children.get(groupKey(null, "material"))).length +
      operations.reduce(
        (n, op) => n + live(m.children.get(groupKey(op, "material"))).length,
        0
      )
  };
}

/**
 * One command that replaces the method's rows with a copy of another
 * method's (`source`, a model with no changes): its parts with the source's
 * when `billOfMaterial`, its operations, with their steps, tools, parameters,
 * slides, step links and corrections, when `billOfProcess`. Each copy is a
 * new row with a new lineage. A part copied without its operation goes on no
 * operation; parts kept while their operations are replaced go on none too,
 * as a delete leaves them. A correction named like one the source brings is
 * kept and takes the source's values and rows, as a correction's name is
 * unique on a method; every other correction is deleted. A copied step
 * keeps its points of use of copied kit lines: the commit judges a new kit
 * line by its item's kit contents.
 */
export function replaceMethod(
  m: MethodModel,
  source: MethodModel,
  newLineageId: () => string,
  { billOfMaterial, billOfProcess }: ReplaceParts
): Command | null {
  if (!billOfMaterial && !billOfProcess) return null;
  if (billOfProcess && hasWaitingCorrection(m)) return null;
  const tx = new Recorder();
  const liveIn = (
    model: MethodModel,
    parent: RowKey | null,
    entity: ModelEntity
  ) =>
    (model.children.get(groupKey(parent, entity)) ?? EMPTY_KEYS).filter(
      (key) => !isGone(model, key)
    );

  /** A level's parts (on its operations and on none), then its operations. */
  const clearLevel = (level: RowKey | null, parts: boolean, ops: boolean) => {
    const operations = liveIn(m, level, "operation");
    if (parts)
      for (const key of [
        ...liveIn(m, level, "material"),
        ...operations.flatMap((op) => liveIn(m, op, "material"))
      ])
        deleteIn(tx, m, key);
    if (ops) for (const key of operations) deleteIn(tx, m, key);
  };

  const sourceCorrections = billOfProcess
    ? liveIn(source, null, "correction")
    : [];
  const byName = new Map(
    sourceCorrections.map((key) => [
      String(source.rows.get(key)!.data.name),
      key
    ])
  );
  /** Source correction → the correction of this method it reuses. */
  const reused = new Map<RowKey, RowKey>();
  clearLevel(null, billOfMaterial, billOfProcess);
  if (billOfProcess)
    for (const key of liveIn(m, null, "correction")) {
      const name = String(rowValues(m.rows.get(key)!, m.edits.get(key)).name);
      const same = byName.get(name);
      if (same && !reused.has(same)) {
        reused.set(same, key);
        clearLevel(key, true, true);
      } else deleteIn(tx, m, key);
    }

  const copies = new Map<RowKey, RowKey>();
  const copyRow = (from: RowKey, parent: RowKey | null, parts: boolean) => {
    const row = source.rows.get(from)!;
    const skip = NOT_COPIED[row.entity];
    const fields = Object.fromEntries(
      Object.entries(row.data).filter(
        ([field, value]) =>
          value !== undefined &&
          !skip?.has(field) &&
          canWriteField(m.root.type, row.entity as MethodRowEntity, field)
      )
    );
    const copy = insertRow(
      tx,
      m,
      { entity: row.entity, parent, after: undefined, fields },
      newLineageId()
    );
    copies.set(from, copy);
    const childEntities =
      row.entity === "operation"
        ? ([
            ...(parts ? (["material"] as const) : []),
            "tool",
            "parameter",
            "step"
          ] as const)
        : row.entity === "step"
          ? (["slide"] as const)
          : [];
    for (const entity of childEntities)
      for (const child of liveIn(source, from, entity))
        copyRow(child, copy, parts);
  };

  const operations = liveIn(source, null, "operation");
  if (billOfProcess)
    for (const op of operations) copyRow(op, null, billOfMaterial);
  if (billOfMaterial) {
    for (const part of liveIn(source, null, "material"))
      copyRow(part, null, true);
    if (!billOfProcess)
      for (const op of operations)
        for (const part of liveIn(source, op, "material"))
          copyRow(part, null, true);
  }

  for (const from of sourceCorrections) {
    const data = source.rows.get(from)!.data as CorrectionValues;
    const fields: CorrectionValues = {
      name: data.name,
      description: data.description,
      returnTo: data.returnTo,
      targetOperation: data.targetOperation
        ? (copies.get(data.targetOperation) ?? null)
        : null,
      targetStep: data.targetStep
        ? (copies.get(data.targetStep) ?? null)
        : null,
      maxAttempts: data.maxAttempts,
      order: data.order
    };
    const kept = reused.get(from);
    if (kept) editIn(tx, m, kept, fields);
    const level =
      kept ??
      insertRow(
        tx,
        m,
        { entity: "correction", parent: null, after: undefined, fields },
        newLineageId()
      );
    copies.set(from, level);
    for (const op of liveIn(source, from, "operation"))
      copyRow(op, level, true);
    for (const part of liveIn(source, from, "material"))
      copyRow(part, level, true);
  }

  for (const [from, copy] of copies) {
    if (!from.startsWith("step:")) continue;
    for (const link of source.links.get(from) ?? EMPTY_LINKS) {
      const target = copies.get(link.target);
      if (target) linkIn(tx, m, copy, { ...link, target });
    }
    const triggers = (source.triggers.get(from) ?? EMPTY_TRIGGERS).flatMap(
      (t): Trigger[] => {
        const correction = copies.get(t.correction);
        return correction
          ? [
              {
                id: null,
                listValue: t.listValue,
                measurementCondition: t.measurementCondition,
                correction
              }
            ]
          : [];
      }
    );
    if (triggers.length > 0) tx.set(m.triggers, copy, triggers);
    const uses = (source.uses.get(from) ?? EMPTY_USES).flatMap(
      (u): KitUse[] => {
        const kit = copies.get(u.kit);
        return kit ? [{ ...u, kit }] : [];
      }
    );
    if (uses.length > 0) tx.set(m.uses, copy, uses);
  }
  return done(tx);
}

/** Sets fields of a row inside a command; a value equal to the saved one drops the edit. */
function editIn(
  tx: Recorder,
  m: MethodModel,
  key: RowKey,
  fields: Readonly<Record<string, unknown>>
) {
  const row = m.rows.get(key)!;
  const next = new Map(m.edits.get(key));
  for (const [field, value] of Object.entries(fields)) {
    if (valuesEqual(row.data[field] ?? null, value ?? null)) next.delete(field);
    else next.set(field, value);
  }
  tx.set(m.edits, key, next.size > 0 ? next : ABSENT);
}

const LINK_TARGET: Record<LinkEntity, "tool" | "material"> = {
  toolStep: "tool",
  materialStep: "material"
};
const sameLink = (a: StepLink, b: Pick<StepLink, "entity" | "target">) =>
  a.entity === b.entity && a.target === b.target;

/** The order a new correction takes: after every correction, as the server gives it. */
export function nextCorrectionOrder(m: MethodModel): number {
  let high = 0;
  for (const key of m.children.get(groupKey(null, "correction")) ?? EMPTY_KEYS)
    high = Math.max(
      high,
      Number(rowValues(m.rows.get(key)!, m.edits.get(key)).order) || 0
    );
  return high + 1;
}

/** Links a step to a tool or a part, or sets a part link's quantity. The server checks that both are on one operation. */
export function linkStep(
  m: MethodModel,
  step: RowKey,
  { entity, target, quantity }: StepLink
): Command | null {
  if (!step.startsWith("step:") || !m.rows.has(step) || isGone(m, step))
    return null;
  if (isLocked(m, step)) return null;
  if (
    !target.startsWith(`${LINK_TARGET[entity]}:`) ||
    !m.rows.has(target) ||
    isGone(m, target)
  )
    return null;
  const tx = new Recorder();
  linkIn(tx, m, step, {
    entity,
    target,
    quantity: entity === "toolStep" ? null : quantity
  });
  return done(tx);
}

export function unlinkStep(
  m: MethodModel,
  step: RowKey,
  link: Pick<StepLink, "entity" | "target">
): Command | null {
  const list = m.links.get(step) ?? EMPTY_LINKS;
  const next = list.filter((l) => !sameLink(l, link));
  if (next.length === list.length) return null;
  if (isLocked(m, step)) return null;
  const tx = new Recorder();
  tx.set(m.links, step, next.length > 0 ? next : ABSENT);
  return tx.patches;
}

const sameUse = (u: KitUse, kit: RowKey, itemId: string) =>
  u.kit === kit && u.itemId === itemId;
/** The server takes any number; a point of use of none, or of no number, is no use. */
const usableQuantity = (quantity: number) =>
  Number.isFinite(quantity) && quantity > 0;
const liveRow = (m: MethodModel, key: RowKey, entity: ModelEntity) =>
  key.startsWith(`${entity}:`) && m.rows.has(key) && !isGone(m, key);

/** Uses a part of a kit line at a step. Null when that part of that kit is already used there. The server checks it against the kit. */
export function addKitUse(
  m: MethodModel,
  step: RowKey,
  { kit, itemId, quantity }: KitUse
): Command | null {
  if (!liveRow(m, step, "step") || !liveRow(m, kit, "material")) return null;
  if (!itemId || !usableQuantity(quantity) || isLocked(m, step)) return null;
  const list = m.uses.get(step) ?? EMPTY_USES;
  if (list.some((u) => sameUse(u, kit, itemId))) return null;
  const tx = new Recorder();
  tx.set(m.uses, step, [...list, { kit, itemId, quantity }]);
  return tx.patches;
}

export function removeKitUse(
  m: MethodModel,
  step: RowKey,
  kit: RowKey,
  itemId: string
): Command | null {
  const list = m.uses.get(step) ?? EMPTY_USES;
  const next = list.filter((u) => !sameUse(u, kit, itemId));
  if (next.length === list.length || isLocked(m, step)) return null;
  const tx = new Recorder();
  tx.set(m.uses, step, next.length > 0 ? next : ABSENT);
  return tx.patches;
}

export function setKitUseQuantity(
  m: MethodModel,
  step: RowKey,
  kit: RowKey,
  itemId: string,
  quantity: number
): Command | null {
  if (!usableQuantity(quantity) || isLocked(m, step)) return null;
  const list = m.uses.get(step) ?? EMPTY_USES;
  const i = list.findIndex((u) => sameUse(u, kit, itemId));
  if (i < 0 || list[i]!.quantity === quantity) return null;
  const tx = new Recorder();
  tx.set(
    m.uses,
    step,
    list.map((u, j) => (j === i ? { kit, itemId, quantity } : u))
  );
  return tx.patches;
}

export type KitUseRefusal = {
  code: "use_not_in_kit" | "use_upstream" | "use_over_quantity";
  kit: RowKey;
  itemId: string;
};

/**
 * PURE. What the server refuses of a step's points of use (`checkUses` in
 * `items.utils.ts`): a part not in the kit, a use on an operation before the
 * one that supplies the kit, and uses of a part that add up to more than the
 * quantity per kit. `kitContents` is the document's, keyed by the saved kit
 * line's id: a new kit line, or one whose item changed, is judged only by
 * where it is issued, as the server checks its contents in the same save. A use of a deleted kit goes
 * with it and is not judged.
 */
export function kitUseRefusals(
  m: MethodModel,
  step: RowKey,
  kitContents: ReadonlyMap<string, ReadonlyMap<string, number>>
): KitUseRefusal[] {
  if (!m.rows.has(step) || isGone(m, step)) return [];
  const operations =
    m.children.get(groupKey(m.rows.get(step)!.level, "operation")) ??
    EMPTY_KEYS;
  const place = (key: RowKey | null) => (key ? operations.indexOf(key) : -1);
  const at = place(m.parent.get(step) ?? null);
  const refusals: KitUseRefusal[] = [];
  for (const { kit, itemId } of m.uses.get(step) ?? EMPTY_USES) {
    if (isGone(m, kit)) continue;
    const refuse = (code: KitUseRefusal["code"]) =>
      refusals.push({ code, kit, itemId });
    // Contents are known only for a saved kit line that keeps its item. The
    // server judges a new or re-itemed kit line by its item's contents in
    // the same save, so the editor claims no refusal it cannot see.
    const kitRow = m.rows.get(kit)!;
    const known =
      kitRow.id !== null &&
      rowValues(kitRow, m.edits.get(kit)).itemId === kitRow.data.itemId;
    const perKit = known ? kitContents.get(kitRow.id!)?.get(itemId) : undefined;
    if (known && perKit === undefined) {
      refuse("use_not_in_kit");
      continue;
    }
    // A kit on no operation is issued before the first: any step may use it.
    const supply = place(m.parent.get(kit) ?? null);
    if (supply >= 0 && at >= 0 && at < supply) refuse("use_upstream");
    if (perKit === undefined) continue;
    // Unlike the server, which refuses the uses past the limit in the order
    // it reads them, every use of an overdrawn part is refused here.
    let total = 0;
    for (const [s, list] of m.uses)
      if (!isGone(m, s))
        for (const u of list) if (sameUse(u, kit, itemId)) total += u.quantity;
    if (total > perKit) refuse("use_over_quantity");
  }
  return refusals;
}

const sameResult = (a: StepResult, b: StepResult) =>
  a.listValue === b.listValue &&
  a.measurementCondition === b.measurementCondition;

/**
 * One command that sends a routing step's result to a correction, or to none
 * (`null`). A result leads to one correction. A result mapped again keeps its
 * saved trigger, so mapping it back is no change. A trigger that waits for
 * approval has no id to change it by yet: it stays.
 */
export function setTrigger(
  m: MethodModel,
  step: RowKey,
  result: StepResult,
  correction: RowKey | null
): Command | null {
  if (!liveRow(m, step, "step") || m.rows.get(step)!.level !== null)
    return null;
  if (correction && !liveRow(m, correction, "correction")) return null;
  if (isLocked(m, correction)) return null;
  const list = m.triggers.get(step) ?? EMPTY_TRIGGERS;
  const i = list.findIndex((t) => sameResult(t, result));
  const at = i < 0 ? undefined : list[i]!;
  if (isWaitingId(at?.id)) return null;
  let next: readonly Trigger[];
  if (!correction) {
    if (!at) return null;
    next = list.filter((_, j) => j !== i);
  } else {
    if (at?.correction === correction) return null;
    const id =
      at?.id ??
      (m.baseTriggers.get(step) ?? EMPTY_TRIGGERS).find((t) =>
        sameResult(t, result)
      )?.id ??
      null;
    const trigger: Trigger = {
      id,
      listValue: result.listValue,
      measurementCondition: result.measurementCondition,
      correction
    };
    next = at
      ? list.map((t, j) => (j === i ? trigger : t))
      : [...list, trigger];
  }
  const tx = new Recorder();
  tx.set(m.triggers, step, next.length > 0 ? next : ABSENT);
  return tx.patches;
}

/** A step's triggers whose correction is on the method: one of a deleted correction goes with it. */
export function liveTriggers(m: MethodModel, step: RowKey): readonly Trigger[] {
  const list = m.triggers.get(step) ?? EMPTY_TRIGGERS;
  return list.some((t) => isGone(m, t.correction))
    ? list.filter((t) => !isGone(m, t.correction))
    : list;
}

/** PURE. The routing steps whose results start `correction`, each with its result, in routing order. */
export function triggersOf(
  m: MethodModel,
  correction: RowKey
): { step: RowKey; trigger: Trigger }[] {
  const out: { step: RowKey; trigger: Trigger }[] = [];
  for (const operation of m.children.get(groupKey(null, "operation")) ??
    EMPTY_KEYS)
    for (const step of m.children.get(groupKey(operation, "step")) ??
      EMPTY_KEYS)
      for (const trigger of m.triggers.get(step) ?? EMPTY_TRIGGERS)
        if (trigger.correction === correction) out.push({ step, trigger });
  return out;
}

// -----------------------------------------------------------------------------
// Reads, derived on demand.
// -----------------------------------------------------------------------------

/** Deleted itself or under a deleted row. Depth is at most 4: a correction's slide. */
export function isGone(m: MethodModel, key: RowKey): boolean {
  for (let k: RowKey | null = key; k; k = m.parent.get(k) ?? null)
    if (m.deleted.has(k)) return true;
  return false;
}

/** A moved row back where it was saved: under its parent, between its saved neighbours. */
function inPlace(m: MethodModel, key: RowKey): boolean {
  const row = m.rows.get(key)!;
  const parent = m.parent.get(key) ?? null;
  if (parent !== row.baseParent) return false;
  if (!ORDER_COLUMN[row.entity]) return true;
  const group = groupKey(parent, row.entity);
  const now = m.children.get(group) ?? EMPTY_KEYS;
  const was = m.baseChildren.get(group) ?? EMPTY_KEYS;
  const i = now.indexOf(key);
  const j = was.indexOf(key);
  return now[i - 1] === was[j - 1] && now[i + 1] === was[j + 1];
}

export type RowChange = {
  readonly isNew: boolean;
  readonly edited: boolean;
  readonly moved: boolean;
};
// One frozen object per combination, so a selector of a row's change keeps its identity.
const ROW_CHANGES: readonly RowChange[] = Array.from({ length: 8 }, (_, n) =>
  Object.freeze({ isNew: !!(n & 1), edited: !!(n & 2), moved: !!(n & 4) })
);

/** A step whose links differ from the saved ones, in any order. */
function linksChanged(m: MethodModel, step: RowKey): boolean {
  const now = m.links.get(step) ?? EMPTY_LINKS;
  const was = m.baseLinks.get(step) ?? EMPTY_LINKS;
  if (now === was) return false;
  return (
    now.length !== was.length ||
    now.some(
      (l) => !was.some((w) => sameLink(w, l) && w.quantity === l.quantity)
    )
  );
}

/** The live points of use: one of a deleted kit goes with the kit, so it is no change of the step's. */
const liveUses = (m: MethodModel, list: readonly KitUse[]) =>
  list.filter((u) => !isGone(m, u.kit));

/** A step whose points of use differ from the saved ones, in any order. */
function usesChanged(m: MethodModel, step: RowKey): boolean {
  const all = m.uses.get(step) ?? EMPTY_USES;
  if (all === (m.baseUses.get(step) ?? EMPTY_USES)) return false;
  const now = liveUses(m, all);
  const was = liveUses(m, m.baseUses.get(step) ?? EMPTY_USES);
  return (
    now.length !== was.length ||
    now.some(
      (u) =>
        !was.some(
          (w) => sameUse(w, u.kit, u.itemId) && w.quantity === u.quantity
        )
    )
  );
}

/** The saved triggers of a step whose correction stays: one of a deleted correction goes with it. */
const baseLiveTriggers = (m: MethodModel, step: RowKey) =>
  (m.baseTriggers.get(step) ?? EMPTY_TRIGGERS).filter(
    (t) => !isGone(m, t.correction)
  );

/** A routing step whose results lead to other corrections than saved. */
function triggersChanged(m: MethodModel, step: RowKey): boolean {
  const all = m.triggers.get(step) ?? EMPTY_TRIGGERS;
  const base = m.baseTriggers.get(step) ?? EMPTY_TRIGGERS;
  if (all === base) return false;
  const now = liveTriggers(m, step);
  const was = baseLiveTriggers(m, step);
  return (
    now.length !== was.length ||
    now.some(
      (t) =>
        !was.some(
          (w) =>
            w.id === t.id && w.correction === t.correction && sameResult(w, t)
        )
    )
  );
}

/**
 * A routing step's results by how they changed, as the review tells them: one
 * that now starts a correction, one that no longer starts any, and one that
 * starts another correction than saved.
 */
function triggerChanges(m: MethodModel, step: RowKey) {
  const changes = { added: 0, removed: 0, moved: 0 };
  if (!triggersChanged(m, step)) return changes;
  const now = liveTriggers(m, step);
  const was = baseLiveTriggers(m, step);
  for (const t of now) {
    const saved = was.find((w) => sameResult(w, t));
    if (!saved) changes.added++;
    else if (saved.correction !== t.correction) changes.moved++;
  }
  for (const w of was)
    if (!now.some((t) => sameResult(w, t))) changes.removed++;
  return changes;
}

/** A step whose links, points of use or triggers are its only change shows as edited. */
const stepChanged = (m: MethodModel, step: RowKey) =>
  linksChanged(m, step) || usesChanged(m, step) || triggersChanged(m, step);

export function rowChange(m: MethodModel, key: RowKey): RowChange {
  const isNew = m.created.has(key);
  // A part or tool given a new place in its list is Moved, not edited.
  const reordered = onlyReordered(m, key);
  const edited =
    !isNew && ((m.edits.has(key) && !reordered) || stepChanged(m, key));
  const moved =
    !isNew &&
    ((reordered && placeChanged(m, key)) ||
      (m.moved.has(key) && !inPlace(m, key)));
  return ROW_CHANGES[+isNew | (+edited << 1) | (+moved << 2)]!;
}

/** A row's values with the user's edits laid over them. */
export function rowValues(
  row: Row,
  edits: ReadonlyMap<string, unknown> | undefined
): Readonly<Record<string, unknown>> {
  return edits ? { ...row.data, ...Object.fromEntries(edits) } : row.data;
}

/**
 * Off: an operation or step kept on the method but left off the jobs and
 * quotes made from it. A step of an operation that is off is off too. A row
 * with no `active` value (a new one, or a job's) is on.
 */
export function isOff(m: MethodModel, key: RowKey): boolean {
  for (let k: RowKey | null = key; k; k = m.parent.get(k) ?? null) {
    const row = m.rows.get(k);
    if (!row || (row.entity !== "operation" && row.entity !== "step")) continue;
    if (rowValues(row, m.edits.get(k)).active === false) return true;
  }
  return false;
}

export type ChangeCounts = {
  edited: number;
  created: number;
  moved: number;
  deleted: number;
  /** Parts, tools and kit parts a step starts using. */
  linked: number;
  /** Parts, tools and kit parts a step stops using, not with a deleted row. */
  unlinked: number;
};

/** All the changes, counted as the review tells them. */
export const totalChanges = (counts: ChangeCounts): number =>
  counts.edited +
  counts.created +
  counts.moved +
  counts.deleted +
  counts.linked +
  counts.unlinked;

/**
 * What a step starts and stops using, and whether a kept use changed its
 * quantity. A use of a deleted row goes with the row: it is no change here.
 */
function stepUseChanges(m: MethodModel, step: RowKey) {
  const live = <T>(list: readonly T[], target: (item: T) => RowKey) =>
    list.filter((item) => !isGone(m, target(item)));
  const links = live(m.links.get(step) ?? EMPTY_LINKS, (l) => l.target);
  const baseLinks = live(m.baseLinks.get(step) ?? EMPTY_LINKS, (l) => l.target);
  const uses = live(m.uses.get(step) ?? EMPTY_USES, (u) => u.kit);
  const baseUses = live(m.baseUses.get(step) ?? EMPTY_USES, (u) => u.kit);
  const sameUse = (a: KitUse, b: KitUse) =>
    a.kit === b.kit && a.itemId === b.itemId;
  const added =
    links.filter((l) => !baseLinks.some((w) => sameLink(w, l))).length +
    uses.filter((u) => !baseUses.some((w) => sameUse(w, u))).length;
  const removed =
    baseLinks.filter((w) => !links.some((l) => sameLink(w, l))).length +
    baseUses.filter((w) => !uses.some((u) => sameUse(w, u))).length;
  const requantified =
    links.some((l) =>
      baseLinks.some((w) => sameLink(w, l) && w.quantity !== l.quantity)
    ) ||
    uses.some((u) =>
      baseUses.some((w) => sameUse(w, u) && w.quantity !== u.quantity)
    );
  return { added, removed, requantified };
}

export function countChanges(m: MethodModel): ChangeCounts {
  const counts: ChangeCounts = {
    edited: 0,
    created: 0,
    moved: 0,
    deleted: 0,
    linked: 0,
    unlinked: 0
  };
  for (const key of m.created) if (!isGone(m, key)) counts.created++;
  for (const key of m.edits.keys())
    if (!m.created.has(key) && !isGone(m, key))
      if (onlyReordered(m, key)) {
        if ((!m.moved.has(key) || inPlace(m, key)) && placeChanged(m, key))
          counts.moved++;
      } else counts.edited++;
  // Each part or tool a step starts or stops using, and each result that
  // starts or stops starting a correction, is a change of its own, as the
  // review tells it. A step whose only other change is a use's quantity, or a
  // result that leads to another correction, is edited.
  for (const step of new Set([
    ...m.links.keys(),
    ...m.baseLinks.keys(),
    ...m.uses.keys(),
    ...m.baseUses.keys(),
    ...m.triggers.keys(),
    ...m.baseTriggers.keys()
  ])) {
    if (isGone(m, step)) continue;
    const { added, removed, requantified } = stepUseChanges(m, step);
    counts.linked += added;
    counts.unlinked += removed;
    const triggers = triggerChanges(m, step);
    counts.created += triggers.added;
    counts.deleted += triggers.removed;
    if (
      !m.edits.has(step) &&
      !m.created.has(step) &&
      (requantified || triggers.moved > 0)
    )
      counts.edited++;
  }
  for (const key of m.moved)
    if (!isGone(m, key) && !inPlace(m, key)) counts.moved++;
  for (const key of m.deleted) if (!m.created.has(key)) counts.deleted++;
  return counts;
}

const CHILD_ENTITIES = ["step", "tool", "parameter", "material"] as const;

/** How a change names the level it edits: a saved correction by its id, a new one by its create's ref. */
const levelRef = (m: MethodModel, level: RowKey): EntityRef =>
  m.created.has(level)
    ? { ref: levelLineage(level) }
    : { lineageId: levelLineage(level) };

/** A correction's values as a change carries them: the operation and step it goes back to by lineage. */
function correctionFields(
  m: MethodModel,
  fields: Readonly<Record<string, unknown>>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [field, value] of Object.entries(fields)) {
    if (field === "id") continue;
    if (field === "targetOperation") {
      const row =
        typeof value === "string" ? m.rows.get(value as RowKey) : undefined;
      out.targetOperation = row ? { lineageId: row.lineageId } : null;
    } else if (field === "targetStep") {
      // A step deleted since: the operation starts at its first, as on delete.
      const key = typeof value === "string" ? (value as RowKey) : null;
      const row = key && !isGone(m, key) ? m.rows.get(key) : undefined;
      out.targetStep = row ? { lineageId: row.lineageId } : null;
    } else out[field] = value ?? null;
  }
  return out;
}

/**
 * PURE. The changeset the server's `methodChangeValidator` takes, and the
 * saved value of each field it updates (`baseValues`, keyed by the row's
 * `methodRowKey` and the field).
 *
 * Creates and moves walk the tree parents first, each row placed after its
 * sibling before it, so the server ends with the same order: the routing,
 * then each correction's own rows, each change naming its correction
 * (`level`). Corrections are made after the rows they go back to, and
 * triggers after the corrections they name. Updates follow, then deletes; a
 * row the server deletes with its saved parent (or its correction) is not
 * named.
 */
export function toChangeset(m: MethodModel): {
  changes: MethodChange[];
  baseValues: Record<string, unknown>;
} {
  const changes: MethodChange[] = [];
  const ref = (key: RowKey) => ({ lineageId: m.rows.get(key)!.lineageId });
  /** The change on the row's level: a correction's own row names it. */
  const at = (level: RowKey | null, change: MethodChange): MethodChange =>
    level ? { ...change, level: levelRef(m, level) } : change;
  const corrections = (
    m.children.get(groupKey(null, "correction")) ?? EMPTY_KEYS
  ).filter((key) => !isGone(m, key));

  const placeGroup = (parent: RowKey | null, entity: MethodRowEntity) => {
    const list = m.children.get(groupKey(parent, entity)) ?? EMPTY_KEYS;
    const ordered = ORDER_COLUMN[entity] !== undefined;
    list.forEach((key, i) => {
      const row = m.rows.get(key)!;
      const position = ordered
        ? { position: { after: i === 0 ? null : ref(list[i - 1]!) } }
        : {};
      const onRow = !isLevelRoot(parent);
      if (m.created.has(key)) {
        changes.push(
          at(row.level, {
            op: "create",
            entity,
            ref: row.lineageId,
            lineageId: row.lineageId,
            ...(onRow ? { parent: ref(parent!) } : {}),
            ...position,
            fields: rowValues(row, m.edits.get(key)) as Record<string, unknown>
          })
        );
      } else if (isMovable(entity) && m.moved.has(key) && !inPlace(m, key)) {
        changes.push(
          at(row.level, {
            op: "move",
            entity,
            lineageId: row.lineageId,
            to:
              entity === "operation" || parent === row.baseParent
                ? {}
                : { operation: onRow ? ref(parent!) : null },
            ...position
          })
        );
      }
    });
  };
  const placeLevel = (root: RowKey | null) => {
    placeGroup(root, "operation");
    placeGroup(root, "material");
    for (const operation of m.children.get(groupKey(root, "operation")) ??
      EMPTY_KEYS) {
      for (const entity of CHILD_ENTITIES) placeGroup(operation, entity);
      for (const step of m.children.get(groupKey(operation, "step")) ??
        EMPTY_KEYS)
        placeGroup(step, "slide");
    }
  };

  placeLevel(null);
  // New corrections after the operations they may go back to.
  for (const key of corrections) {
    if (!m.created.has(key)) continue;
    const row = m.rows.get(key)!;
    changes.push({
      op: "create",
      entity: "correction",
      ref: row.lineageId,
      fields: correctionFields(m, rowValues(row, m.edits.get(key)))
    });
  }
  for (const key of corrections) placeLevel(key);

  const baseValues: Record<string, unknown> = {};
  // Where each moved row sat at the base, so an approval can see a newer
  // move of it: its operation's lineage and its order.
  for (const change of changes) {
    if (change.op !== "move") continue;
    // The editor keys a row as `baseValues` do.
    const key = methodRowKey(change.entity, change.lineageId, change.level);
    const row = m.rows.get(key as RowKey);
    const column = ORDER_COLUMN[change.entity as MethodRowEntity];
    if (!row || !column) continue;
    const k = `${key}:position`;
    const parent = row.baseParent ? m.rows.get(row.baseParent) : undefined;
    baseValues[k] =
      k in m.baseValues
        ? m.baseValues[k]
        : {
            operation: parent?.entity === "operation" ? parent.lineageId : null,
            order: row.data[column] == null ? null : Number(row.data[column])
          };
  }
  for (const [key, fields] of m.edits) {
    if (m.created.has(key) || isGone(m, key)) continue;
    const row = m.rows.get(key)!;
    if (row.entity === "correction") {
      const after = correctionFields(m, Object.fromEntries(fields));
      const before = correctionFields(m, row.data);
      changes.push({
        op: "update",
        entity: "correction",
        lineageId: row.lineageId,
        fields: after
      });
      for (const field of Object.keys(after)) {
        const k = `correction:${row.lineageId}:${field}`;
        baseValues[k] = k in m.baseValues ? m.baseValues[k] : before[field];
      }
      continue;
    }
    changes.push(
      at(row.level, {
        op: "update",
        entity: row.entity,
        lineageId: row.lineageId,
        fields: Object.fromEntries(fields)
      })
    );
    for (const field of fields.keys()) {
      const k = `${key}:${field}`;
      baseValues[k] =
        k in m.baseValues ? m.baseValues[k] : (row.data[field] ?? null);
    }
  }

  // Links after the rows they name exist. A link of a deleted step, tool or
  // part goes with it on the server, so it is not named.
  for (const step of new Set([...m.links.keys(), ...m.baseLinks.keys()])) {
    if (isGone(m, step) || !linksChanged(m, step)) continue;
    const level = m.rows.get(step)!.level;
    const levelOn = level ? levelRef(m, level) : undefined;
    const now = m.links.get(step) ?? EMPTY_LINKS;
    const was = m.baseLinks.get(step) ?? EMPTY_LINKS;
    const id = (l: StepLink) =>
      `${m.rows.get(l.target)!.lineageId}:${m.rows.get(step)!.lineageId}`;
    for (const w of was)
      if (!isGone(m, w.target) && !now.some((l) => sameLink(l, w)))
        changes.push(
          at(level, { op: "delete", entity: w.entity, lineageId: id(w) })
        );
    for (const l of now) {
      if (isGone(m, l.target)) continue;
      const saved = was.find((w) => sameLink(w, l));
      if (!saved)
        changes.push(
          at(level, {
            op: "create",
            entity: l.entity,
            ref: id(l),
            parent: ref(step),
            fields:
              l.entity === "toolStep"
                ? { tool: ref(l.target) }
                : { material: ref(l.target), quantity: l.quantity }
          })
        );
      else if (saved.quantity !== l.quantity) {
        changes.push(
          at(level, {
            op: "update",
            entity: l.entity,
            lineageId: id(l),
            fields: { quantity: l.quantity }
          })
        );
        const k = `${methodRowKey(l.entity, id(l), levelOn)}:quantity`;
        baseValues[k] = k in m.baseValues ? m.baseValues[k] : saved.quantity;
      }
    }
  }

  // Points of use after the kit lines and steps they name exist. One of a
  // deleted step or kit line goes with it on the server, so it is not named.
  for (const step of new Set([...m.uses.keys(), ...m.baseUses.keys()])) {
    if (isGone(m, step) || !usesChanged(m, step)) continue;
    const level = m.rows.get(step)!.level;
    const levelOn = level ? levelRef(m, level) : undefined;
    const now = liveUses(m, m.uses.get(step) ?? EMPTY_USES);
    const was = liveUses(m, m.baseUses.get(step) ?? EMPTY_USES);
    // As the server names a use: `{kitLineage}:{itemId}:{stepLineage}`.
    const id = (u: KitUse) =>
      `${m.rows.get(u.kit)!.lineageId}:${u.itemId}:${m.rows.get(step)!.lineageId}`;
    for (const w of was)
      if (!now.some((u) => sameUse(u, w.kit, w.itemId)))
        changes.push(
          at(level, { op: "delete", entity: "materialUse", lineageId: id(w) })
        );
    for (const u of now) {
      const saved = was.find((w) => sameUse(w, u.kit, u.itemId));
      if (!saved)
        changes.push(
          at(level, {
            op: "create",
            entity: "materialUse",
            ref: id(u),
            parent: ref(step),
            fields: {
              kitMaterial: ref(u.kit),
              itemId: u.itemId,
              quantity: u.quantity
            }
          })
        );
      else if (saved.quantity !== u.quantity) {
        changes.push(
          at(level, {
            op: "update",
            entity: "materialUse",
            lineageId: id(u),
            fields: { quantity: u.quantity }
          })
        );
        const k = `${methodRowKey("materialUse", id(u), levelOn)}:quantity`;
        baseValues[k] = k in m.baseValues ? m.baseValues[k] : saved.quantity;
      }
    }
  }

  // Triggers after the corrections and steps they name. One of a deleted
  // step or correction goes with it on the server, so it is not named.
  const correctionRef = (key: RowKey): EntityRef =>
    m.created.has(key)
      ? { ref: m.rows.get(key)!.lineageId }
      : { lineageId: m.rows.get(key)!.lineageId };
  for (const step of new Set([
    ...m.triggers.keys(),
    ...m.baseTriggers.keys()
  ])) {
    if (isGone(m, step) || !triggersChanged(m, step)) continue;
    const now = liveTriggers(m, step);
    const base = m.baseTriggers.get(step) ?? EMPTY_TRIGGERS;
    for (const w of base)
      if (!isGone(m, w.correction) && !now.some((t) => t.id === w.id))
        changes.push({
          op: "delete",
          entity: "correctionTrigger",
          lineageId: w.id!
        });
    for (const t of now) {
      const saved = t.id ? base.find((w) => w.id === t.id) : undefined;
      if (!saved) {
        const stepLineage = m.rows.get(step)!.lineageId;
        changes.push({
          op: "create",
          entity: "correctionTrigger",
          ref: newTriggerName(stepLineage, t),
          parent: { lineageId: stepLineage },
          fields: {
            correction: correctionRef(t.correction),
            listValue: t.listValue,
            measurementCondition: t.measurementCondition
          }
        });
      } else if (saved.correction !== t.correction) {
        changes.push({
          op: "update",
          entity: "correctionTrigger",
          lineageId: t.id!,
          fields: { correction: correctionRef(t.correction) }
        });
        const k = `correctionTrigger:${t.id}:correction`;
        baseValues[k] =
          k in m.baseValues ? m.baseValues[k] : correctionRef(saved.correction);
      }
    }
  }

  // A saved row the server deletes with its saved parent (a move of a deleted
  // row is not sent). An item method's parts outlive their operation; a
  // deleted correction takes its own rows.
  for (const row of m.rows.values()) {
    if (m.created.has(row.key) || !isGone(m, row.key)) continue;
    if (row.level && m.deleted.has(row.level)) continue;
    const up = row.baseParent;
    const cascades =
      up !== null &&
      !isLevelRoot(up) &&
      !m.created.has(up) &&
      isGone(m, up) &&
      !(m.root.type === "make" && row.entity === "material");
    if (!cascades)
      changes.push(
        at(row.level, {
          op: "delete",
          entity: row.entity,
          lineageId: row.lineageId
        })
      );
  }

  changes.push(...m.extra);
  return { changes, baseValues };
}

/**
 * PURE. The model of a saved method with a draft's changes laid over it. A
 * change it cannot hold is kept in `extra` and sent as it is.
 */
export function loadModel(
  doc: MethodDocument,
  draft: {
    changes: readonly MethodChange[];
    baseValues: Record<string, unknown>;
  } | null,
  newLineageId: () => string,
  levels?: ReadonlyMap<string, MethodDocument>
): MethodModel {
  const m = buildModel(doc, levels);
  if (!draft) return m;
  const refs = new Map<string, RowKey>();
  // undefined: the level is not on the method.
  const levelFor = (
    level: EntityRef | undefined
  ): RowKey | null | undefined => {
    if (!level) return null;
    const key =
      "lineageId" in level
        ? rowKey("correction", level.lineageId)
        : refs.get(level.ref);
    return key && m.rows.has(key) && isCorrectionKey(key) ? key : undefined;
  };
  const extra: MethodChange[] = [];

  for (const change of draft.changes) {
    const level = levelFor(change.level);
    if (level === undefined) {
      extra.push(change);
      continue;
    }
    const find = (entity: ModelEntity, ref: EntityRef): RowKey | undefined => {
      const key =
        "lineageId" in ref
          ? rowKey(
              entity,
              ref.lineageId,
              entity === "correction" ? null : level
            )
          : refs.get(ref.ref);
      return key && m.rows.has(key) && key.startsWith(`${entity}:`)
        ? key
        : undefined;
    };
    // undefined: the reference is not on the method.
    const afterOf = (
      entity: ModelEntity,
      position: { after: EntityRef | null } | undefined
    ): After | false => {
      if (!position) return undefined;
      if (position.after === null) return null;
      return find(entity, position.after) ?? false;
    };
    let applied = false;
    if (change.entity === "correction") {
      applied = loadCorrection(m, change, find, refs, newLineageId);
    } else if (change.entity === "correctionTrigger") {
      applied = loadTrigger(m, change, find);
    } else if (
      change.entity === "toolStep" ||
      change.entity === "materialStep"
    ) {
      applied = loadLink(m, change, find, level);
    } else if (change.entity === "materialUse") {
      applied = loadUse(m, change, find, level);
    } else if (change.op === "create" && isRowEntity(change.entity)) {
      const entity = change.entity;
      const parentEntity = PARENT_ENTITY[entity];
      const parent =
        change.parent && parentEntity
          ? find(parentEntity, change.parent)
          : level;
      const after = afterOf(entity, change.position);
      const column = ORDER_COLUMN[entity];
      const { [column ?? ""]: _order, ...fields } = change.fields;
      const lineageId = change.lineageId ?? newLineageId();
      if (parent !== undefined && after !== false) {
        applied = !!createRow(m, { entity, parent, after, fields }, lineageId);
        if (applied) refs.set(change.ref, rowKey(entity, lineageId, level));
      }
    } else if (change.op === "update") {
      const entity =
        change.entity === "workInstruction" ? "operation" : change.entity;
      const key = isRowEntity(entity) ? find(entity, change) : undefined;
      if (key) {
        setFields(m, key, change.fields);
        applied = true;
      }
    } else if (change.op === "move") {
      const key = find(change.entity, change);
      const target = change.to.operation;
      const to = target ? find("operation", target) : target;
      const after = afterOf(change.entity, change.position);
      if (key && after !== false && !(target && !to)) {
        moveRows(m, [key], { to, after });
        applied = true;
      }
    } else if (change.op === "delete" && isRowEntity(change.entity)) {
      const key = find(change.entity, change);
      if (key) {
        deleteRows(m, [key]);
        applied = true;
      }
    }
    if (!applied) extra.push(change);
  }
  m.extra = extra;
  m.baseValues = draft.baseValues;
  return m;
}

type Find = (entity: ModelEntity, ref: EntityRef) => RowKey | undefined;

/** A draft's correction change laid over the model; false when the model cannot hold it. */
function loadCorrection(
  m: MethodModel,
  change: MethodChange,
  find: Find,
  refs: Map<string, RowKey>,
  newLineageId: () => string
): boolean {
  if (change.op === "move") return false;
  const values = (fields: Record<string, unknown>) => {
    const out: Record<string, unknown> = { ...fields };
    if ("targetOperation" in fields) {
      const target = fields.targetOperation as EntityRef | null | undefined;
      out.targetOperation = target ? (find("operation", target) ?? null) : null;
    }
    if ("targetStep" in fields) {
      const target = fields.targetStep as EntityRef | null | undefined;
      out.targetStep = target ? (find("step", target) ?? null) : null;
    }
    return out;
  };
  if (change.op === "create") {
    // The ref is the new correction's lineage, so its own rows' level stays one key.
    const lineageId = change.ref || newLineageId();
    const fields = {
      name: "",
      description: null,
      returnTo: "Re-inspect",
      targetOperation: null,
      targetStep: null,
      maxAttempts: null,
      order: nextCorrectionOrder(m),
      ...values(change.fields)
    };
    if (
      !createRow(m, { entity: "correction", parent: null, fields }, lineageId)
    )
      return false;
    refs.set(change.ref, rowKey("correction", lineageId));
    return true;
  }
  const key = find("correction", change);
  if (!key) return false;
  if (change.op === "delete") {
    deleteRows(m, [key]);
    return true;
  }
  setFields(m, key, values(change.fields));
  return true;
}

/** The step and trigger a saved trigger id names now. */
function triggerById(m: MethodModel, id: string) {
  for (const [step, list] of m.triggers) {
    const trigger = list.find((t) => t.id === id);
    if (trigger) return { step, trigger };
  }
  return null;
}

/** A draft's trigger change laid over the model; false when the model cannot hold it. */
function loadTrigger(
  m: MethodModel,
  change: MethodChange,
  find: Find
): boolean {
  const correctionOf = (value: unknown) =>
    value && typeof value === "object"
      ? find("correction", value as EntityRef)
      : undefined;
  if (change.op === "create") {
    const step = change.parent && find("step", change.parent);
    const correction = correctionOf(change.fields.correction);
    if (!step || !correction) return false;
    const listValue = change.fields.listValue;
    const condition = change.fields.measurementCondition;
    return !!setTrigger(
      m,
      step,
      {
        listValue: typeof listValue === "string" ? listValue : null,
        measurementCondition:
          condition === "Below Minimum" || condition === "Above Maximum"
            ? condition
            : null
      },
      correction
    );
  }
  if (change.op !== "update" && change.op !== "delete") return false;
  const found = triggerById(m, change.lineageId);
  if (!found) return false;
  if (change.op === "delete")
    return !!setTrigger(m, found.step, found.trigger, null);
  const fields = Object.keys(change.fields);
  if (fields.length !== 1 || fields[0] !== "correction") return false;
  const correction = correctionOf(change.fields.correction);
  if (!correction) return false;
  setTrigger(m, found.step, found.trigger, correction);
  return true;
}

/** A draft's link change laid over the model; false when the model cannot hold it. */
function loadLink(
  m: MethodModel,
  change: MethodChange,
  find: Find,
  level: RowKey | null
): boolean {
  const entity = change.entity as LinkEntity;
  const targetEntity = LINK_TARGET[entity];
  if (change.op === "create") {
    const ref = change.fields[targetEntity] as EntityRef | undefined;
    const step = change.parent && find("step", change.parent);
    const target = ref && find(targetEntity, ref);
    if (!step || !target) return false;
    const quantity = change.fields.quantity;
    return !!linkStep(m, step, {
      entity,
      target,
      quantity: quantity == null ? null : Number(quantity)
    });
  }
  if (change.op !== "update" && change.op !== "delete") return false;
  const [targetLineage, stepLineage, ...rest] = change.lineageId.split(":");
  if (!targetLineage || !stepLineage || rest.length > 0) return false;
  const step = rowKey("step", stepLineage, level);
  const target = rowKey(targetEntity, targetLineage, level);
  if (!m.rows.has(step) || !m.rows.has(target)) return false;
  if (change.op === "delete") return !!unlinkStep(m, step, { entity, target });
  const linked = (m.links.get(step) ?? EMPTY_LINKS).some((l) =>
    sameLink(l, { entity, target })
  );
  if (
    !linked ||
    entity !== "materialStep" ||
    Object.keys(change.fields).some((k) => k !== "quantity")
  )
    return false;
  const quantity = change.fields.quantity;
  linkStep(m, step, {
    entity,
    target,
    quantity: quantity == null ? null : Number(quantity)
  });
  return true;
}

/** A draft's point-of-use change laid over the model; false when the model cannot hold it. */
function loadUse(
  m: MethodModel,
  change: MethodChange,
  find: Find,
  level: RowKey | null
): boolean {
  if (change.op === "create") {
    const ref = change.fields.kitMaterial as EntityRef | undefined;
    const step = change.parent && find("step", change.parent);
    const kit = ref && find("material", ref);
    const itemId = change.fields.itemId;
    if (!step || !kit || typeof itemId !== "string") return false;
    const quantity = Number(change.fields.quantity);
    return !!addKitUse(m, step, { kit, itemId, quantity });
  }
  if (change.op !== "update" && change.op !== "delete") return false;
  const [kitLineage, itemId, stepLineage, ...rest] =
    change.lineageId.split(":");
  if (!kitLineage || !itemId || !stepLineage || rest.length > 0) return false;
  const step = rowKey("step", stepLineage, level);
  const kit = rowKey("material", kitLineage, level);
  if (change.op === "delete") return !!removeKitUse(m, step, kit, itemId);
  const used = (m.uses.get(step) ?? EMPTY_USES).some((u) =>
    sameUse(u, kit, itemId)
  );
  const quantity = Number(change.fields.quantity);
  if (
    !used ||
    !usableQuantity(quantity) ||
    Object.keys(change.fields).some((k) => k !== "quantity")
  )
    return false;
  setKitUseQuantity(m, step, kit, itemId, quantity);
  return true;
}

/** A refusal or conflict's row: `"{entity}:{key}"`, a work instruction its operation's. Link entities keep their own entity. */
export const issueKey = (entity: MethodEntity, key: string) =>
  `${entity === "workInstruction" ? "operation" : entity}:${key}`;

/**
 * PURE. The row a refusal is shown on: `issueKey`, on its correction's level
 * when it names one. A trigger's refusal is its step's: by the saved
 * trigger's id, or the ref `toChangeset` gives a new one.
 */
export function refusalRowKey(
  m: MethodModel,
  refusal: { entity: MethodEntity; key: string; level?: EntityRef }
): string {
  if (refusal.entity === "correctionTrigger") {
    const [stepLineage, result] = refusal.key.split("|");
    if (result !== undefined && stepLineage) return rowKey("step", stepLineage);
    return (
      triggerById(m, refusal.key)?.step ?? `correctionTrigger:${refusal.key}`
    );
  }
  if (!refusal.level) return issueKey(refusal.entity, refusal.key);
  const lineage =
    "lineageId" in refusal.level ? refusal.level.lineageId : refusal.level.ref;
  const entity =
    refusal.entity === "workInstruction" ? "operation" : refusal.entity;
  return `${entity}:${lineage}/${refusal.key}`;
}

const operationNumberCache = new WeakMap<
  readonly RowKey[],
  ReadonlyMap<RowKey, number>
>();

/**
 * PURE. The number each operation carries once saved ("Op 2"), as the server
 * gives it (`renumberOperations` in `items.utils.ts`): 1, 2, 3… by its place,
 * so a create, move or delete renumbers the operations after it. Cached by
 * the operation list, which a create, move or delete replaces.
 */
export function operationNumbers(m: MethodModel): ReadonlyMap<RowKey, number> {
  const list = m.children.get(groupKey(null, "operation")) ?? EMPTY_KEYS;
  const cached = operationNumberCache.get(list);
  if (cached) return cached;
  const numbers = new Map(list.map((key, i) => [key, i + 1] as const));
  operationNumberCache.set(list, numbers);
  return numbers;
}

/**
 * PURE. The number each saved operation had before the draft: 1, 2, 3… by
 * its saved order, whatever gap the stored numbers leave. A new operation has none.
 */
export function savedOperationNumber(
  m: MethodModel,
  key: RowKey
): number | null {
  if (m.created.has(key) || !m.rows.has(key)) return null;
  const order = (k: RowKey) => Number(m.rows.get(k)!.data.order);
  const saved = [...m.rows.keys()]
    .filter(
      (k) =>
        k.startsWith("operation:") &&
        !m.created.has(k) &&
        m.rows.get(k)!.level === m.rows.get(key)!.level
    )
    .sort((a, b) => order(a) - order(b));
  const index = saved.indexOf(key);
  return index === -1 ? null : index + 1;
}

/** How an operation runs: after the one before it, or at the same time. */
export type OperationOrder = "After Previous" | "With Previous";

/** Where an operation runs in the routing, for its label, the tree's rail and the inspector. */
export type OperationSequence = {
  /** "8", or "8a" for one of operations that run together. */
  label: string;
  order: OperationOrder;
  /** The first operation always starts a group, whatever its order says. */
  isFirst: boolean;
  /** The label of the operation before it in the list. */
  previousLabel: string | null;
  /** The labels of its group's operations, itself among them. */
  groupLabels: readonly string[];
  /** The labels of the group before its group. */
  groupPrevLabels: readonly string[];
  /** Its place in its group, from 0. */
  groupIndex: number;
};

const orderOf = (value: unknown): OperationOrder =>
  value === "With Previous" ? "With Previous" : "After Previous";

/** Base 26 letters, for a group of more than 26: a…z, aa, ab… */
const letters = (index: number): string =>
  index < 26
    ? String.fromCharCode(97 + index)
    : letters((index - (index % 26)) / 26 - 1) + letters(index % 26);

/**
 * The sequences of operations in `keys`, grouped as the scheduler runs them
 * (`operationGroups` in `items.utils.ts`): each group takes the next number,
 * and each operation of a group of two or more a letter.
 */
function sequencesOf(
  keys: readonly RowKey[],
  orders: readonly OperationOrder[]
): ReadonlyMap<RowKey, OperationSequence> {
  const groups: number[][] = [];
  keys.forEach((_, i) => {
    if (i > 0 && orders[i] === "With Previous") groups.at(-1)!.push(i);
    else groups.push([i]);
  });
  const labels: string[] = [];
  groups.forEach((group, g) => {
    group.forEach((i, at) => {
      labels[i] = group.length > 1 ? `${g + 1}${letters(at)}` : `${g + 1}`;
    });
  });
  const sequences = new Map<RowKey, OperationSequence>();
  groups.forEach((group, g) => {
    const groupLabels = Object.freeze(group.map((i) => labels[i]!));
    const groupPrevLabels = Object.freeze(
      g > 0 ? groups[g - 1]!.map((i) => labels[i]!) : []
    );
    group.forEach((i, groupIndex) => {
      sequences.set(
        keys[i]!,
        Object.freeze({
          label: labels[i]!,
          order: orders[i]!,
          isFirst: i === 0,
          previousLabel: i > 0 ? labels[i - 1]! : null,
          groupLabels,
          groupPrevLabels,
          groupIndex
        })
      );
    });
  });
  return sequences;
}

const sequenceCache = new WeakMap<
  readonly RowKey[],
  {
    orders: readonly OperationOrder[];
    sequences: ReadonlyMap<RowKey, OperationSequence>;
    labels: ReadonlyMap<RowKey, string>;
  }
>();

/** An operation's order with the user's edit laid over the saved one. */
function currentOrder(m: MethodModel, key: RowKey): OperationOrder {
  const edits = m.edits.get(key);
  return orderOf(
    edits?.has("operationOrder")
      ? edits.get("operationOrder")
      : m.rows.get(key)?.data.operationOrder
  );
}

function sequenceEntry(m: MethodModel, level: RowKey | null = null) {
  const list = m.children.get(groupKey(level, "operation")) ?? EMPTY_KEYS;
  const orders = list.map((key) => currentOrder(m, key));
  const cached = sequenceCache.get(list);
  // The list is replaced by a create, move or delete; an order edit is not,
  // so the orders are compared too.
  if (cached && cached.orders.every((o, i) => o === orders[i])) return cached;
  const sequences = sequencesOf(list, orders);
  const entry = {
    orders,
    sequences,
    labels: new Map([...sequences].map(([k, s]) => [k, s.label] as const))
  };
  sequenceCache.set(list, entry);
  return entry;
}

/**
 * PURE. The label each operation shows ("Op 8", "Op 8a"): operations that run
 * together (`With Previous`) share a number and take a letter each, as the
 * scheduler groups them. [A, B with A, C] → 1a, 1b, 2. The first operation
 * never runs with one before it. Read from the user's edits; cached by the
 * operation list and its orders.
 */
export function operationLabels(m: MethodModel): ReadonlyMap<RowKey, string> {
  return sequenceEntry(m).labels;
}

/** PURE. Each operation's place in the routing: see `OperationSequence`. Same cache as `operationLabels`. */
export function operationSequences(
  m: MethodModel
): ReadonlyMap<RowKey, OperationSequence> {
  return sequenceEntry(m).sequences;
}

/**
 * PURE. An operation's place on its own level: the routing's (`operationSequences`)
 * or, for a correction's operation, among that correction's operations, numbered
 * from 1. Null for no operation.
 */
export function operationSequence(
  m: MethodModel,
  key: RowKey
): OperationSequence | null {
  return (
    sequenceEntry(m, m.rows.get(key)?.level ?? null).sequences.get(key) ?? null
  );
}

/**
 * PURE. The label an operation shows on its level ("8", "8a"); a
 * correction's operations count from 1 apart from the routing's. "" for none.
 */
export function operationLabel(m: MethodModel, key: RowKey): string {
  return sequenceEntry(m, m.rows.get(key)?.level ?? null).labels.get(key) ?? "";
}

const correctionNumberCache = new WeakMap<
  readonly RowKey[],
  ReadonlyMap<RowKey, number>
>();

/** PURE. Each correction's number ("C2"): 1, 2, 3… by its place. Cached by the list. */
export function correctionNumbers(m: MethodModel): ReadonlyMap<RowKey, number> {
  const list = m.children.get(groupKey(null, "correction")) ?? EMPTY_KEYS;
  const cached = correctionNumberCache.get(list);
  if (cached) return cached;
  const numbers = new Map(list.map((key, i) => [key, i + 1] as const));
  correctionNumberCache.set(list, numbers);
  return numbers;
}

/** PURE. The label a saved operation had before the draft, by its saved order and grouping; null for a new one. */
export function savedOperationLabel(
  m: MethodModel,
  key: RowKey
): string | null {
  if (m.created.has(key) || !m.rows.has(key)) return null;
  const order = (k: RowKey) => Number(m.rows.get(k)!.data.order);
  const saved = [...m.rows.keys()]
    .filter(
      (k) =>
        k.startsWith("operation:") &&
        !m.created.has(k) &&
        m.rows.get(k)!.level === m.rows.get(key)!.level
    )
    .sort((a, b) => order(a) - order(b));
  return (
    sequencesOf(
      saved,
      saved.map((k) => orderOf(m.rows.get(k)!.data.operationOrder))
    ).get(key)?.label ?? null
  );
}

/** The time units a new operation starts with when no operation comes before it. */
export const NEW_OPERATION_UNITS = {
  setupUnit: "Total Minutes",
  laborUnit: "Minutes/Piece",
  machineUnit: "Minutes/Piece"
} as const;

/** What a new operation takes from the one it follows: never its times. */
const FOLLOWED_OPERATION_FIELDS = [
  "processId",
  "workCenterId",
  "setupUnit",
  "laborUnit",
  "machineUnit"
] as const;

/**
 * PURE. The fields a new operation on `level` placed at `after` starts with:
 * the process, work center and time units of the operation it follows, so a
 * routing is not entered again for each operation. A unit the operation before
 * it leaves empty, or the first operation's, is the default
 * (`NEW_OPERATION_UNITS`). Only the columns the root's table holds.
 */
export function newOperationFields(
  m: MethodModel,
  level: RowKey | null,
  after: After
): Record<string, unknown> {
  const list = (
    m.children.get(groupKey(level, "operation")) ?? EMPTY_KEYS
  ).filter((key) => !isGone(m, key));
  // `place` puts a row whose `after` is not on the list last.
  const previous =
    after === null
      ? undefined
      : after !== undefined && list.includes(after)
        ? after
        : list.at(-1);
  const fields: Record<string, unknown> = { ...NEW_OPERATION_UNITS };
  if (previous) {
    const v = rowValues(m.rows.get(previous)!, m.edits.get(previous));
    for (const field of FOLLOWED_OPERATION_FIELDS)
      if (v[field] !== null && v[field] !== undefined && v[field] !== "")
        fields[field] = v[field];
  }
  for (const field of Object.keys(fields))
    if (!canWriteField(m.root.type, "operation", field)) delete fields[field];
  return fields;
}

/**
 * PURE. The type an operation takes from its process: a process's type and an
 * operation's share one enum. Null when the process is not in the list, or
 * before the list has loaded.
 */
export function operationTypeFor(
  processId: string | null | undefined,
  processTypes: ReadonlyMap<string, string | null>
): string | null {
  if (!processId) return null;
  return processTypes.get(processId) ?? null;
}

/**
 * PURE. The one work center that runs `processId`, to suggest for an
 * operation that has none; null when none or several do, or before the work
 * centers have loaded.
 */
export function onlyWorkCenterFor(
  processId: string | null | undefined,
  workCenters: ReadonlyMap<string, readonly string[]>
): string | null {
  if (!processId) return null;
  let found: string | null = null;
  for (const [workCenterId, processes] of workCenters) {
    if (!processes.includes(processId)) continue;
    if (found) return null;
    found = workCenterId;
  }
  return found;
}

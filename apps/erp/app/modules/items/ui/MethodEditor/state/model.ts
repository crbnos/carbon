// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { valuesEqual } from "~/modules/shared/shared.utils";
import type {
  EntityRef,
  MethodChange,
  MethodEntity
} from "../../../items.models";
import {
  canWriteField,
  METHOD_ROOT_TABLES,
  METHOD_ROW_ENTITIES,
  type MethodDocument,
  type MethodRowEntity
} from "../../../items.utils";

// The editor's working state: the saved rows, the user's field edits laid
// over them, and the rows the user created, moved and deleted. Nothing here
// plans or refuses a change: the server does, on preview and on commit.
//
// The model is mutated in place by commands, so an edit costs O(1). Every
// leaf a component reads (one row, one row's edits, one sibling list) is
// replaced, never mutated, so a selector of one key keeps its identity when
// another key changes.

/** `"{entity}:{lineageId}"`: a row's identity across revisions. */
export type RowKey = `${MethodRowEntity}:${string}`;
export const rowKey = (entity: MethodRowEntity, lineageId: string): RowKey =>
  `${entity}:${lineageId}`;

export type Row = {
  key: RowKey;
  entity: MethodRowEntity;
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

/** The rows of one entity under one parent (`null`: the method itself). */
type Group = `${RowKey | ""}>${MethodRowEntity}`;
export const groupKey = (
  parent: RowKey | null,
  entity: MethodRowEntity
): Group => `${parent ?? ""}>${entity}`;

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

const PARENT_ENTITY: Record<MethodRowEntity, "operation" | "step" | null> = {
  operation: null,
  material: "operation",
  step: "operation",
  tool: "operation",
  parameter: "operation",
  slide: "step"
};

/** The server computes these from a position; tools and parameters have no order. */
const ORDER_COLUMN: Partial<Record<MethodRowEntity, string>> = {
  operation: "order",
  material: "order",
  step: "sortOrder",
  slide: "sortOrder"
};

export const MOVABLE_ENTITIES = [
  "operation",
  "step",
  "material",
  "tool"
] as const;
export type MovableEntity = (typeof MOVABLE_ENTITIES)[number];
const isMovable = (entity: MethodRowEntity): entity is MovableEntity =>
  (MOVABLE_ENTITIES as readonly string[]).includes(entity);

const isRowEntity = (entity: MethodEntity): entity is MethodRowEntity =>
  (METHOD_ROW_ENTITIES as readonly string[]).includes(entity);

/** PURE. The model of a saved method with no changes. */
export function buildModel(doc: MethodDocument): MethodModel {
  const rows = new Map<RowKey, Row>();
  const parent = new Map<RowKey, RowKey | null>();
  const lists = new Map<Group, RowKey[]>();
  const keyOfId = {
    operation: new Map<string, RowKey>(),
    step: new Map<string, RowKey>(),
    tool: new Map<string, RowKey>(),
    material: new Map<string, RowKey>()
  };
  const materialParent = METHOD_ROOT_TABLES[doc.root.type].materialOperation;

  // METHOD_ROW_ENTITIES lists operations and steps before their children.
  for (const entity of METHOD_ROW_ENTITIES) {
    const parentEntity = PARENT_ENTITY[entity];
    const parentField =
      entity === "material"
        ? materialParent
        : entity === "slide"
          ? "stepId"
          : "operationId";
    for (const data of doc.rows[entity]) {
      const key = rowKey(entity, data.lineageId);
      const up = parentEntity
        ? (keyOfId[parentEntity].get(data[parentField] as string) ?? null)
        : null;
      if (entity in keyOfId)
        keyOfId[entity as keyof typeof keyOfId].set(data.id, key);
      rows.set(key, {
        key,
        entity,
        lineageId: data.lineageId,
        id: data.id,
        data,
        baseParent: up
      });
      parent.set(key, up);
      const group = groupKey(up, entity);
      const list = lists.get(group);
      if (list) list.push(key);
      else lists.set(group, [key]);
    }
  }
  for (const list of lists.values()) {
    const column = ORDER_COLUMN[rows.get(list[0]!)!.entity];
    if (!column) continue;
    const at = (key: RowKey) => rows.get(key)!.data;
    list.sort(
      (a, b) =>
        Number(at(a)[column]) - Number(at(b)[column]) ||
        String(at(a).id).localeCompare(String(at(b).id))
    );
  }
  const children = new Map<Group, readonly RowKey[]>(lists);

  const links = new Map<RowKey, StepLink[]>();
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
  for (const l of doc.toolSteps)
    addLink(l.stepId, "toolStep", keyOfId.tool.get(l.toolId), null);
  for (const l of doc.materialSteps)
    addLink(
      l.stepId,
      "materialStep",
      keyOfId.material.get(l.materialId),
      l.quantity
    );
  const stepLinks = new Map<RowKey, readonly StepLink[]>(links);

  const uses = new Map<RowKey, KitUse[]>();
  for (const u of doc.materialUses) {
    const step = keyOfId.step.get(u.stepId);
    const kit = keyOfId.material.get(u.kitMaterialId);
    if (!step || !kit) continue;
    const use = { kit, itemId: u.itemId, quantity: Number(u.quantity) };
    const list = uses.get(step);
    if (list) list.push(use);
    else uses.set(step, [use]);
  }
  const stepUses = new Map<RowKey, readonly KitUse[]>(uses);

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
  entity: MethodRowEntity,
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

const parentFits = (entity: MethodRowEntity, parent: RowKey | null) => {
  const want = PARENT_ENTITY[entity];
  if (parent === null) return want === null || entity === "material";
  return want !== null && parent.startsWith(`${want}:`);
};

/** One command for one or more fields of one row. A value equal to the saved one drops the edit. */
export function setFields(
  m: MethodModel,
  key: RowKey,
  fields: Readonly<Record<string, unknown>>
): Command | null {
  const row = m.rows.get(key);
  if (!row) return null;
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
  entity: MethodRowEntity;
  parent: RowKey | null;
  after?: After;
  fields: Readonly<Record<string, unknown>>;
};

export function createRow(
  m: MethodModel,
  { entity, parent, after, fields }: CreateInput,
  lineageId: string
): Command | null {
  const key = rowKey(entity, lineageId);
  if (m.rows.has(key) || !parentFits(entity, parent)) return null;
  if (parent && (!m.rows.has(parent) || isGone(m, parent))) return null;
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
  const key = rowKey(entity, lineageId);
  tx.set(m.rows, key, {
    key,
    entity,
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
    const from = m.parent.get(key) ?? null;
    const parent = to === undefined || row.entity === "operation" ? from : to;
    if (!parentFits(row.entity, parent)) continue;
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
  { to, step, from, after }: RowPlace
): Command | null {
  const row = m.rows.get(key);
  if (!row || (row.entity !== "material" && row.entity !== "tool")) return null;
  if (isGone(m, key) || !parentFits(row.entity, to)) return null;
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
  for (const key of keys) {
    if (!m.rows.has(key) || isGone(m, key)) continue;
    if (m.root.type === "make" && key.startsWith("operation:")) {
      for (const material of m.children.get(groupKey(key, "material")) ??
        EMPTY_KEYS) {
        unplace(tx, m, material);
        place(tx, m, material, "material", null, undefined);
        if (!m.created.has(material)) tx.flag(m.moved, material, true);
      }
    }
    unplace(tx, m, key);
    tx.flag(m.deleted, key, true);
  }
  return done(tx);
}

/** A step's key names it in inspection results: a copy starts without one. */
const NOT_COPIED: Partial<Record<MethodRowEntity, readonly string[]>> = {
  step: ["key"]
};

/**
 * Copies a row right after itself under the same parent, in one command. An
 * operation's copy takes copies of its steps, parts, tools and parameters; a
 * step's, of its slides. Each copied step keeps its links, pointed at the
 * copies when the parts and tools were copied with it. A part or tool copied
 * where it is listed under a step (`listedUnder`) is linked to that step, so
 * the copy is listed right under it.
 */
export function duplicateRow(
  m: MethodModel,
  key: RowKey,
  newLineageId: () => string,
  listedUnder: RowKey | null = null
): Command | null {
  if (!m.rows.has(key) || isGone(m, key)) return null;
  const tx = new Recorder();
  const copies = new Map<RowKey, RowKey>();

  const copyOne = (from: RowKey, parent: RowKey | null, after: After) => {
    const row = m.rows.get(from)!;
    const skip = NOT_COPIED[row.entity] ?? [];
    const fields = Object.fromEntries(
      Object.entries(rowValues(row, m.edits.get(from))).filter(
        ([field, value]) =>
          value !== undefined &&
          !skip.includes(field) &&
          canWriteField(m.root.type, row.entity, field)
      )
    );
    const copy = insertRow(
      tx,
      m,
      { entity: row.entity, parent, after, fields },
      newLineageId()
    );
    copies.set(from, copy);
    const childEntities =
      row.entity === "operation"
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

const LINK_TARGET: Record<LinkEntity, "tool" | "material"> = {
  toolStep: "tool",
  materialStep: "material"
};
const sameLink = (a: StepLink, b: Pick<StepLink, "entity" | "target">) =>
  a.entity === b.entity && a.target === b.target;

/** Links a step to a tool or a part, or sets a part link's quantity. The server checks that both are on one operation. */
export function linkStep(
  m: MethodModel,
  step: RowKey,
  { entity, target, quantity }: StepLink
): Command | null {
  if (!step.startsWith("step:") || !m.rows.has(step) || isGone(m, step))
    return null;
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
  const tx = new Recorder();
  tx.set(m.links, step, next.length > 0 ? next : ABSENT);
  return tx.patches;
}

const sameUse = (u: KitUse, kit: RowKey, itemId: string) =>
  u.kit === kit && u.itemId === itemId;
/** The server takes any number; a point of use of none, or of no number, is no use. */
const usableQuantity = (quantity: number) =>
  Number.isFinite(quantity) && quantity > 0;
const liveRow = (m: MethodModel, key: RowKey, entity: MethodRowEntity) =>
  key.startsWith(`${entity}:`) && m.rows.has(key) && !isGone(m, key);

/** Uses a part of a kit line at a step. Null when that part of that kit is already used there. The server checks it against the kit. */
export function addKitUse(
  m: MethodModel,
  step: RowKey,
  { kit, itemId, quantity }: KitUse
): Command | null {
  if (!liveRow(m, step, "step") || !liveRow(m, kit, "material")) return null;
  if (!itemId || !usableQuantity(quantity)) return null;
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
  if (next.length === list.length) return null;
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
  if (!usableQuantity(quantity)) return null;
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
 * line's id, so a new kit line holds nothing yet. A use of a deleted kit goes
 * with it and is not judged.
 */
export function kitUseRefusals(
  m: MethodModel,
  step: RowKey,
  kitContents: ReadonlyMap<string, ReadonlyMap<string, number>>
): KitUseRefusal[] {
  if (!m.rows.has(step) || isGone(m, step)) return [];
  const operations = m.children.get(groupKey(null, "operation")) ?? EMPTY_KEYS;
  const place = (key: RowKey | null) => (key ? operations.indexOf(key) : -1);
  const at = place(m.parent.get(step) ?? null);
  const refusals: KitUseRefusal[] = [];
  for (const { kit, itemId } of m.uses.get(step) ?? EMPTY_USES) {
    if (isGone(m, kit)) continue;
    const refuse = (code: KitUseRefusal["code"]) =>
      refusals.push({ code, kit, itemId });
    const kitId = m.rows.get(kit)!.id;
    const perKit = kitId ? kitContents.get(kitId)?.get(itemId) : undefined;
    if (perKit === undefined) {
      refuse("use_not_in_kit");
      continue;
    }
    // A kit on no operation is issued before the first: any step may use it.
    const supply = place(m.parent.get(kit) ?? null);
    if (supply >= 0 && at >= 0 && at < supply) refuse("use_upstream");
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

// -----------------------------------------------------------------------------
// Reads, derived on demand.
// -----------------------------------------------------------------------------

/** Deleted itself or under a deleted row. Depth is at most 3. */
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

/** A step whose links or points of use are its only change shows as edited. */
const stepChanged = (m: MethodModel, step: RowKey) =>
  linksChanged(m, step) || usesChanged(m, step);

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
};

export function countChanges(m: MethodModel): ChangeCounts {
  const counts: ChangeCounts = { edited: 0, created: 0, moved: 0, deleted: 0 };
  for (const key of m.created) if (!isGone(m, key)) counts.created++;
  for (const key of m.edits.keys())
    if (!m.created.has(key) && !isGone(m, key))
      if (onlyReordered(m, key)) {
        if ((!m.moved.has(key) || inPlace(m, key)) && placeChanged(m, key))
          counts.moved++;
      } else counts.edited++;
  // A step whose only change is its links or points of use is edited too.
  for (const step of new Set([
    ...m.links.keys(),
    ...m.baseLinks.keys(),
    ...m.uses.keys(),
    ...m.baseUses.keys()
  ]))
    if (
      !m.edits.has(step) &&
      !m.created.has(step) &&
      !isGone(m, step) &&
      stepChanged(m, step)
    )
      counts.edited++;
  for (const key of m.moved)
    if (!isGone(m, key) && !inPlace(m, key)) counts.moved++;
  for (const key of m.deleted) if (!m.created.has(key)) counts.deleted++;
  return counts;
}

const CHILD_ENTITIES = ["step", "tool", "parameter", "material"] as const;

/**
 * PURE. The changeset the server's `methodChangeValidator` takes, and the
 * saved value of each field it updates (`baseValues`, keyed
 * `"{entity}:{lineageId}:{field}"`).
 *
 * Creates and moves walk the tree parents first, each row placed after its
 * sibling before it, so the server ends with the same order. Updates follow,
 * then deletes; a row the server deletes with its saved parent is not named.
 */
export function toChangeset(m: MethodModel): {
  changes: MethodChange[];
  baseValues: Record<string, unknown>;
} {
  const changes: MethodChange[] = [];
  const ref = (key: RowKey) => ({ lineageId: m.rows.get(key)!.lineageId });

  const placeGroup = (parent: RowKey | null, entity: MethodRowEntity) => {
    const list = m.children.get(groupKey(parent, entity)) ?? EMPTY_KEYS;
    const ordered = ORDER_COLUMN[entity] !== undefined;
    list.forEach((key, i) => {
      const row = m.rows.get(key)!;
      const position = ordered
        ? { position: { after: i === 0 ? null : ref(list[i - 1]!) } }
        : {};
      if (m.created.has(key)) {
        changes.push({
          op: "create",
          entity,
          ref: row.lineageId,
          lineageId: row.lineageId,
          ...(parent ? { parent: ref(parent) } : {}),
          ...position,
          fields: rowValues(row, m.edits.get(key)) as Record<string, unknown>
        });
      } else if (isMovable(entity) && m.moved.has(key) && !inPlace(m, key)) {
        changes.push({
          op: "move",
          entity,
          lineageId: row.lineageId,
          to:
            entity === "operation" || parent === row.baseParent
              ? {}
              : { operation: parent ? ref(parent) : null },
          ...position
        });
      }
    });
  };

  placeGroup(null, "operation");
  placeGroup(null, "material");
  for (const operation of m.children.get(groupKey(null, "operation")) ??
    EMPTY_KEYS) {
    for (const entity of CHILD_ENTITIES) placeGroup(operation, entity);
    for (const step of m.children.get(groupKey(operation, "step")) ??
      EMPTY_KEYS)
      placeGroup(step, "slide");
  }

  const baseValues: Record<string, unknown> = {};
  // Where each moved row sat at the base, so an approval can see a newer
  // move of it: its operation's lineage and its order.
  for (const change of changes) {
    if (change.op !== "move") continue;
    const key = rowKey(change.entity as MethodRowEntity, change.lineageId);
    const row = m.rows.get(key);
    const column = ORDER_COLUMN[change.entity as MethodRowEntity];
    if (!row || !column) continue;
    const k = `${change.entity}:${change.lineageId}:position`;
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
    changes.push({
      op: "update",
      entity: row.entity,
      lineageId: row.lineageId,
      fields: Object.fromEntries(fields)
    });
    for (const field of fields.keys()) {
      const k = `${row.entity}:${row.lineageId}:${field}`;
      baseValues[k] =
        k in m.baseValues ? m.baseValues[k] : (row.data[field] ?? null);
    }
  }

  // Links after the rows they name exist. A link of a deleted step, tool or
  // part goes with it on the server, so it is not named.
  for (const step of new Set([...m.links.keys(), ...m.baseLinks.keys()])) {
    if (isGone(m, step) || !linksChanged(m, step)) continue;
    const now = m.links.get(step) ?? EMPTY_LINKS;
    const was = m.baseLinks.get(step) ?? EMPTY_LINKS;
    const id = (l: StepLink) =>
      `${m.rows.get(l.target)!.lineageId}:${m.rows.get(step)!.lineageId}`;
    for (const w of was)
      if (!isGone(m, w.target) && !now.some((l) => sameLink(l, w)))
        changes.push({ op: "delete", entity: w.entity, lineageId: id(w) });
    for (const l of now) {
      if (isGone(m, l.target)) continue;
      const saved = was.find((w) => sameLink(w, l));
      if (!saved)
        changes.push({
          op: "create",
          entity: l.entity,
          ref: id(l),
          parent: ref(step),
          fields:
            l.entity === "toolStep"
              ? { tool: ref(l.target) }
              : { material: ref(l.target), quantity: l.quantity }
        });
      else if (saved.quantity !== l.quantity) {
        changes.push({
          op: "update",
          entity: l.entity,
          lineageId: id(l),
          fields: { quantity: l.quantity }
        });
        const k = `${l.entity}:${id(l)}:quantity`;
        baseValues[k] = k in m.baseValues ? m.baseValues[k] : saved.quantity;
      }
    }
  }

  // Points of use after the kit lines and steps they name exist. One of a
  // deleted step or kit line goes with it on the server, so it is not named.
  for (const step of new Set([...m.uses.keys(), ...m.baseUses.keys()])) {
    if (isGone(m, step) || !usesChanged(m, step)) continue;
    const now = liveUses(m, m.uses.get(step) ?? EMPTY_USES);
    const was = liveUses(m, m.baseUses.get(step) ?? EMPTY_USES);
    // As the server names a use: `{kitLineage}:{itemId}:{stepLineage}`.
    const id = (u: KitUse) =>
      `${m.rows.get(u.kit)!.lineageId}:${u.itemId}:${m.rows.get(step)!.lineageId}`;
    for (const w of was)
      if (!now.some((u) => sameUse(u, w.kit, w.itemId)))
        changes.push({ op: "delete", entity: "materialUse", lineageId: id(w) });
    for (const u of now) {
      const saved = was.find((w) => sameUse(w, u.kit, u.itemId));
      if (!saved)
        changes.push({
          op: "create",
          entity: "materialUse",
          ref: id(u),
          parent: ref(step),
          fields: {
            kitMaterial: ref(u.kit),
            itemId: u.itemId,
            quantity: u.quantity
          }
        });
      else if (saved.quantity !== u.quantity) {
        changes.push({
          op: "update",
          entity: "materialUse",
          lineageId: id(u),
          fields: { quantity: u.quantity }
        });
        const k = `materialUse:${id(u)}:quantity`;
        baseValues[k] = k in m.baseValues ? m.baseValues[k] : saved.quantity;
      }
    }
  }

  // A saved row the server deletes with its saved parent (a move of a deleted
  // row is not sent). An item method's parts outlive their operation.
  for (const row of m.rows.values()) {
    if (m.created.has(row.key) || !isGone(m, row.key)) continue;
    const up = row.baseParent;
    const cascades =
      up !== null &&
      !m.created.has(up) &&
      isGone(m, up) &&
      !(m.root.type === "make" && row.entity === "material");
    if (!cascades)
      changes.push({
        op: "delete",
        entity: row.entity,
        lineageId: row.lineageId
      });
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
  newLineageId: () => string
): MethodModel {
  const m = buildModel(doc);
  if (!draft) return m;
  const refs = new Map<string, RowKey>();
  const find = (
    entity: MethodRowEntity,
    ref: EntityRef
  ): RowKey | undefined => {
    const key =
      "lineageId" in ref ? rowKey(entity, ref.lineageId) : refs.get(ref.ref);
    return key && m.rows.has(key) && key.startsWith(`${entity}:`)
      ? key
      : undefined;
  };
  // undefined: the reference is not on the method.
  const afterOf = (
    entity: MethodRowEntity,
    position: { after: EntityRef | null } | undefined
  ): After | false => {
    if (!position) return undefined;
    if (position.after === null) return null;
    return find(entity, position.after) ?? false;
  };
  const extra: MethodChange[] = [];

  for (const change of draft.changes) {
    let applied = false;
    if (change.entity === "toolStep" || change.entity === "materialStep") {
      applied = loadLink(m, change, find);
    } else if (change.entity === "materialUse") {
      applied = loadUse(m, change, find);
    } else if (change.op === "create" && isRowEntity(change.entity)) {
      const entity = change.entity;
      const parentEntity = PARENT_ENTITY[entity];
      const parent =
        change.parent && parentEntity
          ? find(parentEntity, change.parent)
          : null;
      const after = afterOf(entity, change.position);
      const column = ORDER_COLUMN[entity];
      const { [column ?? ""]: _order, ...fields } = change.fields;
      const lineageId = change.lineageId ?? newLineageId();
      if (parent !== undefined && after !== false) {
        applied = !!createRow(m, { entity, parent, after, fields }, lineageId);
        if (applied) refs.set(change.ref, rowKey(entity, lineageId));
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

/** A draft's link change laid over the model; false when the model cannot hold it. */
function loadLink(
  m: MethodModel,
  change: MethodChange,
  find: (entity: MethodRowEntity, ref: EntityRef) => RowKey | undefined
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
  const step = rowKey("step", stepLineage);
  const target = rowKey(targetEntity, targetLineage);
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
  find: (entity: MethodRowEntity, ref: EntityRef) => RowKey | undefined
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
  const step = rowKey("step", stepLineage);
  const kit = rowKey("material", kitLineage);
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
    .filter((k) => k.startsWith("operation:") && !m.created.has(k))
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

function sequenceEntry(m: MethodModel) {
  const list = m.children.get(groupKey(null, "operation")) ?? EMPTY_KEYS;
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

/** PURE. The label a saved operation had before the draft, by its saved order and grouping; null for a new one. */
export function savedOperationLabel(
  m: MethodModel,
  key: RowKey
): string | null {
  if (m.created.has(key) || !m.rows.has(key)) return null;
  const order = (k: RowKey) => Number(m.rows.get(k)!.data.order);
  const saved = [...m.rows.keys()]
    .filter((k) => k.startsWith("operation:") && !m.created.has(k))
    .sort((a, b) => order(a) - order(b));
  return (
    sequencesOf(
      saved,
      saved.map((k) => orderOf(m.rows.get(k)!.data.operationOrder))
    ).get(key)?.label ?? null
  );
}

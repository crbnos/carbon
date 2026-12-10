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
  /** Only fields whose value differs from `row.data`. */
  edits: Map<RowKey, ReadonlyMap<string, unknown>>;
  created: Set<RowKey>;
  moved: Set<RowKey>;
  deleted: Set<RowKey>;
  /** A restored draft's changes the model does not hold (links, points of use, rows gone from the method): sent as they are, for the server to judge. */
  extra: readonly MethodChange[];
  /** A restored draft's `baseValues`: they win over the document's, so a resumed draft keeps the base it was made on. */
  baseValues: Readonly<Record<string, unknown>>;
};

export const EMPTY_KEYS: readonly RowKey[] = Object.freeze([]);
export const EMPTY_LINKS: readonly StepLink[] = Object.freeze([]);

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

  return {
    root: doc.root,
    rows,
    parent,
    children,
    baseChildren: new Map(children),
    links: stepLinks,
    baseLinks: new Map(stepLinks),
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
  return tx.patches;
}

/**
 * Moves rows, in the order given, to an operation (`to`; `undefined` keeps
 * each row's parent, `null` takes a part off every operation) and after
 * `after` among the siblings of `after`'s entity; rows of other entities go
 * last. Each later row goes after the one before it.
 */
export function moveRows(
  m: MethodModel,
  keys: readonly RowKey[],
  { to, after }: { to?: RowKey | null; after?: After }
): Command | null {
  const tx = new Recorder();
  const cursor = new Map<MethodRowEntity, After>();
  for (const key of keys) {
    const row = m.rows.get(key);
    if (!row || !isMovable(row.entity) || isGone(m, key)) continue;
    const parent =
      to === undefined || row.entity === "operation"
        ? (m.parent.get(key) ?? null)
        : to;
    if (!parentFits(row.entity, parent)) continue;
    if (parent && (!m.rows.has(parent) || isGone(m, parent))) continue;
    const anchor = cursor.has(row.entity)
      ? cursor.get(row.entity)
      : after === null || (after && after.startsWith(`${row.entity}:`))
        ? after
        : undefined;
    unplace(tx, m, key);
    place(tx, m, key, row.entity, parent, anchor === key ? undefined : anchor);
    if (!m.created.has(key)) tx.flag(m.moved, key, true);
    cursor.set(row.entity, key);
  }
  return done(tx);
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
  const link: StepLink = {
    entity,
    target,
    quantity: entity === "toolStep" ? null : quantity
  };
  const list = m.links.get(step) ?? EMPTY_LINKS;
  const i = list.findIndex((l) => sameLink(l, link));
  if (i >= 0 && list[i]!.quantity === link.quantity) return null;
  const tx = new Recorder();
  tx.set(
    m.links,
    step,
    i < 0 ? [...list, link] : list.map((l, j) => (j === i ? link : l))
  );
  return tx.patches;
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

export function rowChange(m: MethodModel, key: RowKey): RowChange {
  const isNew = m.created.has(key);
  const edited = !isNew && (m.edits.has(key) || linksChanged(m, key));
  const moved = !isNew && m.moved.has(key) && !inPlace(m, key);
  return ROW_CHANGES[+isNew | (+edited << 1) | (+moved << 2)]!;
}

/** A row's values with the user's edits laid over them. */
export function rowValues(
  row: Row,
  edits: ReadonlyMap<string, unknown> | undefined
): Readonly<Record<string, unknown>> {
  return edits ? { ...row.data, ...Object.fromEntries(edits) } : row.data;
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
    if (!m.created.has(key) && !isGone(m, key)) counts.edited++;
  // A step whose only change is its links is edited too.
  for (const step of new Set([...m.links.keys(), ...m.baseLinks.keys()]))
    if (
      !m.edits.has(step) &&
      !m.created.has(step) &&
      !isGone(m, step) &&
      linksChanged(m, step)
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

/** A refusal or conflict's row: `"{entity}:{key}"`, a work instruction its operation's. Link entities keep their own entity. */
export const issueKey = (entity: MethodEntity, key: string) =>
  `${entity === "workInstruction" ? "operation" : entity}:${key}`;

const operationNumberCache = new WeakMap<
  readonly RowKey[],
  ReadonlyMap<RowKey, number>
>();

/**
 * PURE. The number each operation carries once saved ("Op 20"): its saved
 * `order`, or for one created or moved here the order the server gives it
 * from its place (`orderFor` in `items.utils.ts`: between its neighbours, or
 * one past the last). Cached by the operation list, which a create, move or
 * delete replaces.
 */
export function operationNumbers(m: MethodModel): ReadonlyMap<RowKey, number> {
  const list = m.children.get(groupKey(null, "operation")) ?? EMPTY_KEYS;
  const cached = operationNumberCache.get(list);
  if (cached) return cached;
  const saved = (key: RowKey) => {
    if (m.created.has(key) || m.moved.has(key)) return null;
    const order = Number(m.rows.get(key)?.data.order);
    return Number.isFinite(order) ? order : null;
  };
  const numbers = new Map<RowKey, number>();
  let prev: number | null = null;
  for (let i = 0; i < list.length; i++) {
    const key = list[i]!;
    const own = saved(key);
    let number: number;
    if (own !== null && (prev === null || own > prev)) number = own;
    else {
      let next: number | null = null;
      for (let j = i + 1; j < list.length && next === null; j++) {
        const later = saved(list[j]!);
        if (later !== null && (prev === null || later > prev)) next = later;
      }
      number =
        prev === null
          ? next === null
            ? 1
            : next - 1
          : next === null
            ? prev + 1
            : (prev + next) / 2;
    }
    numbers.set(key, number);
    prev = number;
  }
  operationNumberCache.set(list, numbers);
  return numbers;
}

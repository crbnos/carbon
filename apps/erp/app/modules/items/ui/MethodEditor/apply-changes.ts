// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { valuesEqual } from "../../../shared/shared.utils";
import type { MethodChange, MethodEntity } from "../../items.models";
import {
  type MethodDocument,
  type MethodPlan,
  type MethodRefusal,
  type MethodRowEntity,
  METHOD_ROW_ENTITIES,
  planMethodChange
} from "../../items.utils";

/** How a row differs from the saved method. */
export type RowMark = "added" | "changed" | "moved" | "deleted";

export type WorkingCopy = {
  /** The method as it will be once saved. A deleted row stays, marked, so the outline can show it struck through. */
  doc: MethodDocument;
  /** By `"{entity}:{lineageId}"`. A row with no mark is as saved. */
  marks: Map<string, RowMark>;
  /** The changes the server will refuse: shown as hints, decided on save. */
  refusals: MethodRefusal[];
  /** The id and lineage of each row the changes create, by its ref. */
  created: MethodPlan["created"];
};

// One row can be touched by several changes: added wins, then deleted, then moved.
const MARK_RANK: Record<RowMark, number> = {
  changed: 0,
  moved: 1,
  deleted: 2,
  added: 3
};
const MARK_OF = {
  create: "added",
  update: "changed",
  move: "moved",
  delete: "deleted"
} as const;

export const markKey = (entity: string, lineageId: string) =>
  `${entity}:${lineageId}`;

/**
 * PURE. The saved method with a changeset applied, by the planner the commit
 * runs, so the editor shows what the server would write. Ids of created rows
 * follow the order of the changes, so the same changes give the same ids.
 */
export function applyChanges(
  head: MethodDocument,
  changes: readonly MethodChange[]
): WorkingCopy {
  let n = 0;
  const plan = planMethodChange(head, changes, {
    newId: (prefix) => `${prefix}_draft${++n}`
  });

  const rows = {} as MethodDocument["rows"];
  for (const entity of METHOD_ROW_ENTITIES) {
    const writes = plan.rows[entity];
    const updates = new Map(writes.updates.map((u) => [u.id, u.data]));
    rows[entity as MethodRowEntity] = [
      ...head.rows[entity].map((row) => {
        const data = updates.get(row.id);
        return data ? { ...row, ...data } : row;
      }),
      ...writes.inserts
    ];
  }

  const linkKey = (a: string, b: string) => `${a}:${b}`;
  const removedToolSteps = new Set(
    plan.toolSteps.deletes.map((l) => linkKey(l.toolId, l.stepId))
  );
  const materialStepWrites = new Map(
    [...plan.materialSteps.updates, ...plan.materialSteps.deletes].map((l) => [
      linkKey(l.materialId, l.stepId),
      l
    ])
  );
  const removedMaterialSteps = new Set(
    plan.materialSteps.deletes.map((l) => linkKey(l.materialId, l.stepId))
  );
  const useQuantities = new Map(
    plan.materialUses.updates.map((u) => [u.id, u.quantity])
  );
  const removedUses = new Set(plan.materialUses.deletes);

  const marks = new Map<string, RowMark>();
  for (const change of plan.changes) {
    const key = markKey(change.entity, change.lineageId);
    const mark = MARK_OF[change.op];
    const current = marks.get(key);
    if (!current || MARK_RANK[mark] > MARK_RANK[current]) marks.set(key, mark);
  }

  return {
    doc: {
      ...head,
      rows,
      toolSteps: [
        ...head.toolSteps.filter(
          (l) => !removedToolSteps.has(linkKey(l.toolId, l.stepId))
        ),
        ...plan.toolSteps.inserts
      ],
      materialSteps: [
        ...head.materialSteps
          .filter(
            (l) => !removedMaterialSteps.has(linkKey(l.materialId, l.stepId))
          )
          .map(
            (l) => materialStepWrites.get(linkKey(l.materialId, l.stepId)) ?? l
          ),
        ...plan.materialSteps.inserts
      ],
      materialUses: [
        ...head.materialUses
          .filter((u) => !removedUses.has(u.id))
          .map((u) =>
            useQuantities.has(u.id)
              ? { ...u, quantity: useQuantities.get(u.id)! }
              : u
          ),
        ...plan.materialUses.inserts
      ]
    },
    marks,
    refusals: plan.refusals,
    created: plan.created
  };
}

/** A field the saved method changed under the user's changes, or a row it deleted (no field). */
export type EditorConflict = {
  entity: MethodEntity;
  lineageId: string;
  field?: string;
};

const ROW_ENTITY = new Set<string>(METHOD_ROW_ENTITIES);

/** The saved row of an entity and lineage. Work instructions are their operation's. */
function headRow(
  head: MethodDocument,
  entity: MethodEntity,
  lineageId: string
) {
  const rowEntity = entity === "workInstruction" ? "operation" : entity;
  if (!ROW_ENTITY.has(rowEntity)) return undefined;
  return head.rows[rowEntity as MethodRowEntity].find(
    (row) => row.lineageId === lineageId
  );
}

/**
 * PURE. The saved value of each field the changes edit, keyed
 * `"{entity}:{lineageId}:{field}"`, added to the ones already recorded: what a
 * resumed draft compares against to find what changed under it.
 */
export function baseValuesFor(
  head: MethodDocument,
  baseValues: Readonly<Record<string, unknown>>,
  changes: readonly MethodChange[]
): Record<string, unknown> {
  const next = { ...baseValues };
  for (const change of changes) {
    if (change.op !== "update") continue;
    const row = headRow(head, change.entity, change.lineageId);
    if (!row) continue;
    for (const field of Object.keys(change.fields)) {
      const key = `${change.entity}:${change.lineageId}:${field}`;
      if (!(key in next)) next[key] = row[field] ?? null;
    }
  }
  return next;
}

/** PURE. The fields of a draft's base that the saved method no longer holds. */
export function draftConflicts(
  head: MethodDocument,
  baseValues: Readonly<Record<string, unknown>>
): EditorConflict[] {
  const conflicts: EditorConflict[] = [];
  const deleted = new Set<string>();
  for (const [key, base] of Object.entries(baseValues)) {
    const [entity, lineageId, field] = key.split(":") as [
      MethodEntity,
      string,
      string
    ];
    const row = headRow(head, entity, lineageId);
    if (!row) {
      if (!deleted.has(`${entity}:${lineageId}`)) {
        deleted.add(`${entity}:${lineageId}`);
        conflicts.push({ entity, lineageId });
      }
    } else if (!valuesEqual(row[field] ?? null, base)) {
      conflicts.push({ entity, lineageId, field });
    }
  }
  return conflicts;
}

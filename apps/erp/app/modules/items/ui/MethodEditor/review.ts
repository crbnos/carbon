// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ChangeNoticeItemDiff } from "../../items.models";
import {
  type ChildrenByOperationId,
  diffMethod,
  type MethodDocument,
  type MethodRow
} from "../../items.utils";
import { markKey, type WorkingCopy } from "./apply-changes";

/** The operations' children, by operation id, without the rows the changes delete. */
function childrenOf(
  doc: MethodDocument,
  keep: (entity: string, row: MethodRow) => boolean
) {
  const children: ChildrenByOperationId = Object.fromEntries(
    doc.rows.operation.map((op) => [
      op.id,
      { steps: [], parameters: [], tools: [] }
    ])
  );
  for (const [entity, list] of [
    ["step", "steps"],
    ["parameter", "parameters"],
    ["tool", "tools"]
  ] as const) {
    for (const row of doc.rows[entity]) {
      if (keep(entity, row)) {
        children[row.operationId as string]?.[list].push(row);
      }
    }
  }
  return children;
}

/** Names for id fields, by field: `{ processId: Map<id, name> }`. */
export type ReviewLabels = Readonly<
  Record<string, ReadonlyMap<string, string>>
>;

const NO_LABELS: ReviewLabels = {};

/** The row with each labelled id field shown by its name, when one is known. */
function named(row: MethodRow, labels: ReviewLabels): MethodRow {
  let out = row;
  for (const [field, names] of Object.entries(labels)) {
    const name = names.get(row[field] as string);
    if (name !== undefined) out = { ...out, [field]: name };
  }
  return out;
}

/**
 * PURE. What saving the working copy changes in the saved method, paired by
 * lineage, in the change notice diff's shape so its viewer renders it.
 * Operation id fields in `labels` show by name; both sides map the same way,
 * so the pairing and what counts as changed do not move.
 */
export function reviewDiff(
  head: MethodDocument,
  working: WorkingCopy,
  labels: ReviewLabels = NO_LABELS
): ChangeNoticeItemDiff {
  const live = (entity: string, row: MethodRow) =>
    working.marks.get(markKey(entity, row.lineageId)) !== "deleted";
  const all = () => true;
  const target = working.doc;
  const diff = diffMethod({
    pairBy: "lineageId",
    baseMaterials: head.rows.material,
    targetMaterials: target.rows.material.filter((r) => live("material", r)),
    baseOperations: head.rows.operation.map((r) => named(r, labels)),
    targetOperations: target.rows.operation
      .filter((r) => live("operation", r))
      .map((r) => named(r, labels)),
    baseOperationChildren: childrenOf(head, all),
    targetOperationChildren: childrenOf(target, live)
  });
  return {
    affectedItemId: head.root.id,
    itemId: head.root.itemId,
    ...diff
  };
}

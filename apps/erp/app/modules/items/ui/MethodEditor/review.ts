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

/**
 * PURE. What saving the working copy changes in the saved method, paired by
 * lineage, in the change notice diff's shape so its viewer renders it.
 */
export function reviewDiff(
  head: MethodDocument,
  working: WorkingCopy
): ChangeNoticeItemDiff {
  const live = (entity: string, row: MethodRow) =>
    working.marks.get(markKey(entity, row.lineageId)) !== "deleted";
  const all = () => true;
  const target = working.doc;
  const diff = diffMethod({
    pairBy: "lineageId",
    baseMaterials: head.rows.material,
    targetMaterials: target.rows.material.filter((r) => live("material", r)),
    baseOperations: head.rows.operation,
    targetOperations: target.rows.operation.filter((r) => live("operation", r)),
    baseOperationChildren: childrenOf(head, all),
    targetOperationChildren: childrenOf(target, live)
  });
  return {
    affectedItemId: head.root.id,
    itemId: head.root.itemId,
    ...diff
  };
}

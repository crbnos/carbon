// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { queueCardKey } from "@carbon/lib/production/queue-order";
import type { Item } from "#/components/Kanban";

export type BatchTotals = {
  size: number;
  quantity: number;
  targetQuantity: number;
  jobReadableIds: string[];
};

/**
 * Collapse operations sharing a jobOperationBatchId into one card: keep the
 * first as the card, tag it with the member count and summed quantities.
 */
export function collapseBatches(
  items: Item[],
  batchTotals: Map<string, BatchTotals>,
  queueMembersByBatch: Map<string, { id: string; priority: number }[]>
): Item[] {
  const byBatch = new Map<string, Item[]>();
  const result: Item[] = [];
  for (const item of items) {
    // Require a resolvable batch (readableId comes from the join to
    // jobOperationBatch): a stale batchId whose header is gone must not suppress
    // the op — render it as an individual card, mirroring the ERP board.
    if (item.batchId && item.batchReadableId) {
      const arr = byBatch.get(item.batchId);
      if (arr) arr.push(item);
      else byBatch.set(item.batchId, [item]);
    } else {
      result.push(item);
    }
  }
  for (const [batchId, members] of byBatch) {
    const total = batchTotals.get(batchId);
    // The batch runs as one, so any member projected late makes the run late.
    const conflicted = members.filter((m) => m.hasConflict);
    // The earliest dated member deadline is the batch's binding constraint.
    // Only Hard and Soft Deadline carry a due date; an ASAP job can still hold
    // a stale one.
    const earliest = members.reduce<Item | undefined>((acc, m) => {
      if (
        !m.dueDate ||
        m.deadlineType === "ASAP" ||
        m.deadlineType === "No Deadline"
      )
        return acc;
      if (!acc?.dueDate || m.dueDate < acc.dueDate) return m;
      return acc;
    }, undefined);
    result.push({
      ...members[0],
      // The batch runs at its most urgent member's place in the whole queue,
      // as Next up and the ERP board rank it; a filter must not move it.
      ...queueCardKey(queueMembersByBatch.get(batchId) ?? members),
      dueDate: earliest?.dueDate ?? members[0].dueDate,
      deadlineType: earliest?.deadlineType ?? members[0].deadlineType,
      hasConflict: conflicted.length > 0 || undefined,
      conflictReason: conflicted.length
        ? conflicted
            .map((m) =>
              m.conflictReason ? `${m.title}: ${m.conflictReason}` : m.title
            )
            .join("\n")
        : undefined,
      // The earliest member's start day, or none when any member has none.
      startDate: members.some((m) => !m.startDate)
        ? undefined
        : members.map((m) => m.startDate!).sort()[0],
      batchSize: total?.size ?? members.length,
      batchJobReadableIds:
        total?.jobReadableIds ?? members.map((m) => m.title).filter(Boolean),
      quantity:
        total?.quantity ??
        members.reduce((sum, m) => sum + (m.quantity ?? 0), 0),
      targetQuantity:
        total?.targetQuantity ??
        members.reduce((sum, m) => sum + (m.targetQuantity ?? 0), 0)
    });
  }
  return result;
}

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { toInstantMs, toIsoDate } from "./date-utils.ts";
import type {
  DeadlineType,
  OperationWithJobInfo,
  ScheduledOperation
} from "./types.ts";

/**
 * Deadline type priority order (lower number = higher priority)
 */
const DEADLINE_PRIORITY: Record<string, number> = {
  ASAP: 0,
  "Hard Deadline": 1,
  "Soft Deadline": 2,
  "No Deadline": 3
};

/**
 * The date a job is promised for, or null. Only a Hard or Soft Deadline holds
 * one: the job form hides the due date of an ASAP or No Deadline job, so a
 * date left on one is a promise nobody can see. Need-by targets, lateness
 * conflicts and newly-late notices all read this.
 */
export function committedDueDate(job: {
  deadlineType?: DeadlineType | string | null;
  dueDate?: string | null;
}): string | null {
  return job.deadlineType === "Hard Deadline" ||
    job.deadlineType === "Soft Deadline"
    ? (job.dueDate ?? null)
    : null;
}

/**
 * Get deadline priority value (for sorting)
 */
function getDeadlinePriority(
  deadlineType: DeadlineType | string | null | undefined
): number {
  return DEADLINE_PRIORITY[deadlineType || "No Deadline"] ?? 3;
}

/** Sorts after every ISO date: an operation with no start date comes last. */
const NO_START_DATE = "~";

/**
 * Sort operations into their per-work-center dispatch sequence. The dispatch
 * order IS the forward-ASAP placement order — one source of truth for what runs
 * next — so the placed start date is the primary key:
 * 1. Placed start date (earliest first, nulls last) — Primary
 * 2. Job Priority (lower number = higher priority) - Secondary
 * 3. Deadline Type (ASAP > Hard > Soft > No Deadline)
 * 4. Planned finish (earliest first, nulls last)
 * 5. Operation id — the order is total, so it is the same on every run
 */
export function sortOperationsByPriority<T extends OperationWithJobInfo>(
  operations: T[]
): T[] {
  // Read each date once, not at every comparison: the queues are sorted again
  // for every job of a run.
  const queue = operations.map((operation) => ({
    operation,
    startDate: operation.startDate
      ? toIsoDate(operation.startDate)!
      : NO_START_DATE,
    jobPriority: operation.jobPriority ?? 0,
    deadline: getDeadlinePriority(operation.deadlineType),
    finish: operation.projectedCompletionAt
      ? toInstantMs(operation.projectedCompletionAt)
      : Number.POSITIVE_INFINITY
  }));
  queue.sort((a, b) => {
    if (a.startDate !== b.startDate) return a.startDate < b.startDate ? -1 : 1;
    if (a.jobPriority !== b.jobPriority) return a.jobPriority - b.jobPriority;
    if (a.deadline !== b.deadline) return a.deadline - b.deadline;
    // The start date is only a day, so operations placed on the same day
    // queue in the order they are planned to finish.
    if (a.finish !== b.finish) return a.finish < b.finish ? -1 : 1;
    return a.operation.id < b.operation.id
      ? -1
      : a.operation.id > b.operation.id
        ? 1
        : 0;
  });
  return queue.map(({ operation }) => operation);
}

/**
 * Assign sequential integer priorities to sorted operations
 * Uses simple sequential numbering (1, 2, 3, ...)
 */
export function assignSequentialPriorities<T extends { id: string }>(
  sortedOperations: T[]
): Map<string, number> {
  const priorities = new Map<string, number>();

  sortedOperations.forEach((op, index) => {
    priorities.set(op.id, index + 1);
  });

  return priorities;
}

/**
 * Group operations by work center
 */
export function groupOperationsByWorkCenter<
  T extends { workCenterId: string | null }
>(operations: T[]): Map<string | null, T[]> {
  const groups = new Map<string | null, T[]>();

  for (const op of operations) {
    const wcId = op.workCenterId;
    if (!groups.has(wcId)) {
      groups.set(wcId, []);
    }
    groups.get(wcId)!.push(op);
  }

  return groups;
}

/**
 * Calculate priorities for all operations grouped by work center
 * Returns a map of operation ID to priority number
 */
export function calculatePrioritiesByWorkCenter(
  operations: OperationWithJobInfo[]
): Map<string, number> {
  const allPriorities = new Map<string, number>();

  // Group by work center. An outside op runs at the supplier: a work center
  // it carries is a stale in-house one, so it is numbered in no queue.
  const byWorkCenter = groupOperationsByWorkCenter(
    operations.filter((op) => op.operationType !== "Outside Processing")
  );

  // Calculate priorities for each work center independently
  for (const [, wcOperations] of byWorkCenter) {
    // Sort into placement order (start date ascending), then number 1, 2, 3…
    const sorted = sortOperationsByPriority(wcOperations);

    // Assign sequential priorities
    const priorities = assignSequentialPriorities(sorted);

    // Merge into all priorities
    for (const [opId, priority] of priorities) {
      allPriorities.set(opId, priority);
    }
  }

  return allPriorities;
}

/**
 * Convert scheduled operations to OperationWithJobInfo format
 * for priority calculation
 */
export function toOperationWithJobInfo(
  operation: ScheduledOperation,
  jobPriority: number | null,
  jobDeadlineType: DeadlineType | null
): OperationWithJobInfo {
  return {
    id: operation.id,
    startDate: operation.startDate,
    deadlineType: operation.deadlineType ?? jobDeadlineType,
    jobPriority,
    workCenterId: operation.workCenterId ?? null,
    projectedCompletionAt: operation.projectedCompletionAt ?? null,
    operationType: operation.operationType ?? null
  };
}

/**
 * Apply calculated priorities to scheduled operations
 */
export function applyPriorities(
  operations: Map<string, ScheduledOperation>,
  priorities: Map<string, number>
): Map<string, ScheduledOperation> {
  const result = new Map<string, ScheduledOperation>();

  for (const [opId, op] of operations) {
    const priority = priorities.get(opId) ?? op.priority;
    result.set(opId, {
      ...op,
      priority
    });
  }

  return result;
}

export { DEADLINE_PRIORITY };

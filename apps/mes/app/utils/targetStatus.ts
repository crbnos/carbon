// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { parseDate } from "@internationalized/date";

/**
 * The operation's projected completion date, and how many days it falls after
 * the date the operation is needed by. On or before that date, or with no
 * projection, it is on target.
 */
export function behindTarget(operation: {
  projectedCompletionAt?: string | null;
  operationDueDate?: string | null;
}): {
  projectedCompletionDate: string | null;
  daysBehindTarget: number;
  isBehindTarget: boolean;
} {
  const projectedCompletionDate = operation.projectedCompletionAt
    ? operation.projectedCompletionAt.slice(0, 10)
    : null;
  const daysBehindTarget =
    projectedCompletionDate && operation.operationDueDate
      ? parseDate(projectedCompletionDate).compare(
          parseDate(operation.operationDueDate.slice(0, 10))
        )
      : 0;
  return {
    projectedCompletionDate,
    daysBehindTarget,
    isBehindTarget: daysBehindTarget > 0
  };
}

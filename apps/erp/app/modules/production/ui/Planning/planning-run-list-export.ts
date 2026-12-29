// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { formatDurationMilliseconds } from "@carbon/utils/duration";
import { parseAbsolute } from "@internationalized/date";
import type { PlanningRunListItem } from "~/modules/production/types";

/** Milliseconds between a run's two instants, without a JS Date. */
export function planningRunDurationMs(row: {
  startedAt: string;
  completedAt: string;
}): number {
  return parseAbsolute(row.completedAt, "UTC").compare(
    parseAbsolute(row.startedAt, "UTC")
  );
}

/**
 * The MRP Runs column computed from the row, by column id. The table exports
 * it with this, and the background CSV export writes the same value
 * (`planningRunsList.exportValues`). Typed on the full row: the registry
 * infers the list's row type from it.
 */
export const PLANNING_RUN_LIST_EXPORT_VALUES = {
  duration: (row: PlanningRunListItem) =>
    formatDurationMilliseconds(planningRunDurationMs(row)),
  // the Items column's id is its filter's, `itemId`; its value is the count
  itemId: (row: PlanningRunListItem) => String(row.itemCount)
} satisfies Record<string, (row: PlanningRunListItem) => string | null>;

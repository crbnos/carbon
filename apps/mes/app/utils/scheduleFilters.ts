// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getDueUrgency } from "#/components/Kanban/dueUrgency";

export const scheduleDates = ["today", "week", "overdue"] as const;
export type ScheduleDate = (typeof scheduleDates)[number];

/** The known buckets in a `date` filter value (`today` or `today,week`). */
export function parseDates(value: string | null | undefined): ScheduleDate[] {
  return (value ?? "")
    .split(",")
    .filter((v): v is ScheduleDate =>
      (scheduleDates as readonly string[]).includes(v)
    );
}

/**
 * True when the card is in any chosen bucket. No bucket, or no location day
 * (`bounds` null), shows every card. `today` and `weekEnd` are YYYY-MM-DD.
 */
export function matchesDates(
  card: {
    startDate?: string | null;
    dueDate?: string | null;
    deadlineType?: string | null;
    hasConflict?: boolean | null;
    status?: string | null;
  },
  dates: readonly ScheduleDate[],
  bounds: { today: string; weekEnd: string } | null
): boolean {
  if (dates.length === 0 || bounds === null) return true;
  // Date-only strings compare as strings, as dueUrgency.ts does.
  return dates.some((date) => {
    if (date === "overdue") return getDueUrgency(card, bounds.today) === "late";
    const end = date === "today" ? bounds.today : bounds.weekEnd;
    return !card.startDate || card.startDate <= end;
  });
}

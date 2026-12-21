// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { now, parseAbsolute } from "@internationalized/date";

/** "Xh Ym" from clock-in to clock-out, or to now while the entry is open.
 *  The table shows it and the background CSV export writes it. */
export function timecardDuration(
  clockIn: string | null | undefined,
  clockOut: string | null | undefined
): string {
  if (!clockIn) return "—";
  let ms: number;
  try {
    const end = clockOut ? parseAbsolute(clockOut, "UTC") : now("UTC");
    ms = end.compare(parseAbsolute(clockIn, "UTC"));
  } catch {
    // Not an ISO time with an offset: show nothing rather than break the row.
    return "—";
  }
  // Whole minutes, then whole hours: integer division by remainder.
  const totalMinutes = (ms - (ms % 60_000)) / 60_000;
  const minutes = totalMinutes % 60;
  const hours = (totalMinutes - minutes) / 60;
  return `${hours}h ${minutes}m`;
}

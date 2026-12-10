// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * How long a call has waited, as `m:ss`, or `h:mm:ss` past an hour.
 * @param since - the ISO instant the call was made
 * @param now - epoch milliseconds, from `useNow`
 */
export function formatWait(since: string, now: number): string {
  // Instants only: the date-handling exception for elapsed time. Whole
  // seconds by integer arithmetic, as `formatClock` does.
  const ms = Math.max(0, now - Date.parse(since));
  const total = (ms - (ms % 1000)) / 1000;
  const seconds = total % 60;
  const minutes = ((total % 3600) - seconds) / 60;
  const hours = (total - (total % 3600)) / 3600;
  const ss = String(seconds).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${ss}`
    : `${minutes}:${ss}`;
}

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { parseDate } from "@internationalized/date";

/** The whole days from `windowStart` to `date`, both `YYYY-MM-DD`. */
export function dayIndex(date: string, windowStart: string): number {
  return parseDate(date).compare(parseDate(windowStart));
}

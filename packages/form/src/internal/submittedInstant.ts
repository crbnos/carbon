// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  type CalendarDateTime,
  parseAbsolute,
  toCalendarDateTime,
  toZoned
} from "@internationalized/date";

/**
 * The instant a date-time field submits for the wall time it shows. While
 * that is still the wall time of the instant the field was given, it submits
 * that instant: turning the wall time back into one takes the first copy of
 * a fall-back hour, an hour early for a time in the second.
 */
export function submittedInstant(
  given: string | undefined,
  picked: CalendarDateTime | undefined,
  timeZone: string
): string {
  if (!picked) return "";
  if (given) {
    const original = parseAbsolute(given, timeZone);
    if (toCalendarDateTime(original).compare(picked) === 0) {
      return original.toAbsoluteString();
    }
  }
  return toZoned(picked, timeZone).toAbsoluteString();
}

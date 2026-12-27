// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useInterval } from "@carbon/react";
import { getLocalTimeZone, now, parseAbsolute } from "@internationalized/date";
import { useState } from "react";
import {
  type EventTotals,
  getEventTotals,
  type TimedEvent
} from "../eventTime";

/**
 * Live per-work-type totals (only `employeeId`'s when given); ticks while an event is open, and `frozen` holds the last value.
 */
export function useEventTotals(
  events: TimedEvent[],
  frozen = false,
  employeeId?: string
): EventTotals {
  const [timeNow, setTimeNow] = useState(() => now(getLocalTimeZone()));
  const running = events.some((e) => !e.endTime);
  useInterval(
    () => setTimeNow(now(getLocalTimeZone())),
    running && !frozen ? 1000 : null
  );
  return getEventTotals(events, timeNow, employeeId);
}

/**
 * `baseMs` plus the time since `startTime`, ticking each second while
 * `startTime` is set (a running clock); just `baseMs` otherwise.
 */
export function useElapsedSince(startTime: string | null, baseMs = 0) {
  const [timeNow, setTimeNow] = useState(() => now(getLocalTimeZone()));
  useInterval(
    () => setTimeNow(now(getLocalTimeZone())),
    startTime ? 1000 : null
  );
  if (!startTime) return baseMs;
  return (
    baseMs +
    Math.max(0, timeNow.compare(parseAbsolute(startTime, timeNow.timeZone)))
  );
}

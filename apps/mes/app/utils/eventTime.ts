// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { parseAbsolute, type ZonedDateTime } from "@internationalized/date";

export type EventTotals = { setup: number; labor: number; machine: number };

export type TimedEvent = {
  id: string;
  type?: string | null;
  startTime: string;
  endTime?: string | null;
  duration?: number | null;
  employeeId?: string | null;
};

/**
 * Milliseconds per work type, every operator or only `employeeId`'s: ended events by stored duration, open ones live to `now`.
 */
export function getEventTotals(
  events: TimedEvent[],
  now: ZonedDateTime,
  employeeId?: string
): EventTotals {
  const totals: EventTotals = { setup: 0, labor: 0, machine: 0 };
  for (const event of events) {
    if (employeeId && event.employeeId !== employeeId) continue;
    const key = event.type?.toLowerCase();
    if (key !== "setup" && key !== "labor" && key !== "machine") continue;
    if (event.endTime) {
      totals[key] += (event.duration ?? 0) * 1000;
    } else {
      totals[key] += Math.max(
        0,
        now.compare(parseAbsolute(event.startTime, now.timeZone))
      );
    }
  }
  return totals;
}

/**
 * The open event a timer button acts on: the operator's own Setup or Labor; Machine time is the machine's, whoever started it.
 */
export function ownOpenEvent<E extends TimedEvent>(
  events: E[],
  type: "Setup" | "Labor" | "Machine",
  employeeId: string
): E | undefined {
  return events.find(
    (e) =>
      e.type === type &&
      !e.endTime &&
      (type === "Machine" || e.employeeId === employeeId)
  );
}

/**
 * What already clocks the operator in, so an automatic Start skips: any open event of theirs (the exclusive Start would end it), or the open event of the type it starts (a colleague's or the sensor's Machine).
 */
export function clockedInEvent<E extends TimedEvent>(
  events: E[],
  type: "Setup" | "Labor" | "Machine",
  employeeId: string
): E | undefined {
  return (
    ownOpenEvent(events, type, employeeId) ??
    events.find((e) => !e.endTime && e.employeeId === employeeId)
  );
}

export function formatClock(ms: number) {
  const total = Math.max(0, ms);
  const s = (total - (total % 1000)) / 1000;
  return [(s - (s % 3600)) / 3600, ((s % 3600) - (s % 60)) / 60, s % 60]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
}

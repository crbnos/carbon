// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Availability-window + slot-walking utilities for finite scheduling.
 * Pure functions — no DB access.
 *
 * Work centers are no longer "always open": machine availability comes from the
 * machine-availability ladder (explicit `workCenterShift` rows → the location's
 * shifts → a stock Mon–Fri 08:00–16:00 week), or one continuous window for an
 * `alwaysOn` (lights-out) machine. People windows (`employeeShift` ⋈ `shift`)
 * refine the machine calendar for attended operations — a person can't run a
 * closed machine, so member windows are intersected with the machine's.
 *
 * Timeline instants (window bounds, slot ends, "now") are carried as
 * epoch-milliseconds `number`s — timezone-agnostic absolute instants, per
 * `.claude/rules/date-handling.md`. Calendar/wall-clock derivation goes through
 * `@internationalized/date`.
 */

import {
  type CalendarDate,
  CalendarDateTime,
  parseDate,
  toZoned
} from "@internationalized/date";
import {
  DAY_MS,
  HOUR_MS,
  type LocalDay,
  localDayOf,
  MINUTE_MS,
  SECOND_MS
} from "./date-utils.ts";

export type CalendarShiftRow = {
  dayOfWeek: number; // 0 = Sunday .. 6 = Saturday
  startTime: string; // "HH:MM" or "HH:MM:SS", local to the shift's timezone
  endTime: string;
};

export type CalendarWindow = {
  /** epoch-ms */
  start: number;
  /** epoch-ms */
  end: number;
};

/**
 * Stock default operating week (availability-ladder rung 3): Mon–Fri
 * 08:00–16:00 in the location's timezone, used when a work center has no
 * explicit shifts and its location has none either. An 8-hour working day
 * (no break carve-out), matching the people views' FALLBACK_SHIFT_HOURS = 8 so
 * machine and people capacity assume the same default day.
 */
export const STOCK_WEEK_SHIFTS: CalendarShiftRow[] = [1, 2, 3, 4, 5].map(
  (dayOfWeek) => ({ dayOfWeek, startTime: "08:00", endTime: "16:00" })
);

/**
 * Convert a local wall-clock time on a local calendar day to the UTC instant
 * (epoch-ms). `toZoned`'s default "compatible" disambiguation handles DST: a
 * time inside the spring-forward gap shifts to the post-gap hour; a repeated
 * fall-back time takes its first occurrence.
 */
export function shiftTimeToDate(
  day: CalendarDate,
  time: string,
  timezone: string
): number {
  const [h, m, s] = time.split(":").map((v) => Number(v));
  return toZoned(
    new CalendarDateTime(day.year, day.month, day.day, h ?? 0, m ?? 0, s ?? 0),
    timezone
  )
    .toDate()
    .getTime();
}

/**
 * A shift time on a local day, without the time zone conversion on a day no
 * clock change touches. An end of "24:00" is when the next day begins: the
 * conversion would read hour 24 by the host's time zone, not the shift's.
 */
function shiftTimeOn(
  day: LocalDay,
  nextDay: LocalDay,
  time: string,
  timezone: string
): number {
  const [h = 0, m = 0, s = 0] = time.split(":").map((v) => Number(v));
  if (h >= 24) {
    return shiftTimeOn(nextDay, nextDay, `${h - 24}:${m}:${s}`, timezone);
  }
  if (day.end - day.start !== DAY_MS) {
    return shiftTimeToDate(parseDate(day.dateKey), time, timezone);
  }
  return day.start + h * HOUR_MS + m * MINUTE_MS + s * SECOND_MS;
}

/** Clip an interval to [rangeStart, rangeEnd); null if empty. */
function clip(
  start: number,
  end: number,
  rangeStart: number,
  rangeEnd: number
): { start: number; end: number } | null {
  const s = Math.max(start, rangeStart);
  const e = Math.min(end, rangeEnd);
  return e > s ? { start: s, end: e } : null;
}

/**
 * Merge raw ms intervals into disjoint, chronologically sorted windows. With
 * `keepShifts` each shift stays a window of its own, so a person's shift
 * keeps the day it starts: one that overlaps the shift before it starts where
 * that one ends, and nothing is joined.
 */
function mergeIntervals(
  intervals: { start: number; end: number }[],
  { keepShifts = false }: { keepShifts?: boolean } = {}
): CalendarWindow[] {
  const sorted = [...intervals].sort((a, b) => a.start - b.start);
  const result: CalendarWindow[] = [];
  for (const i of sorted) {
    const prev = result[result.length - 1];
    if (keepShifts) {
      const start = prev ? Math.max(i.start, prev.end) : i.start;
      if (i.end > start) result.push({ start, end: i.end });
    } else if (prev && i.start <= prev.end) {
      if (i.end > prev.end) {
        prev.end = i.end;
      }
    } else {
      result.push({ start: i.start, end: i.end });
    }
  }
  return result;
}

/**
 * Expand a weekly shift pattern into concrete, disjoint, chronologically
 * sorted working windows over [rangeStart, rangeEnd).
 *
 * - Empty `shifts` => one 24x7 window covering the whole range (a person with
 *   no shift assignment is always available).
 * - An overnight shift row (endTime <= startTime) runs into the next day.
 * - `keepShifts`: each shift is a window of its own (`mergeIntervals`), as a
 *   person's roster needs. A work center's touching shifts join.
 */
export function expandCalendar(
  shifts: CalendarShiftRow[],
  rangeStart: number,
  rangeEnd: number,
  timezone = "UTC",
  options: { keepShifts?: boolean } = {}
): CalendarWindow[] {
  if (rangeEnd <= rangeStart) {
    return [];
  }

  if (shifts.length === 0) {
    return [{ start: rangeStart, end: rangeEnd }];
  }

  // From the day before: its overnight shift can reach into the range.
  const intervals: { start: number; end: number }[] = [];
  let day = localDayOf(localDayOf(rangeStart, timezone).start - 1, timezone);
  while (day.start < rangeEnd) {
    const nextDay = localDayOf(day.end, timezone);
    for (const shift of shifts) {
      if (shift.dayOfWeek !== day.weekday) continue;
      const start = shiftTimeOn(day, nextDay, shift.startTime, timezone);
      let end = shiftTimeOn(day, nextDay, shift.endTime, timezone);
      if (end <= start) {
        // overnight shift: ends the next local day
        const dayAfter = localDayOf(nextDay.end, timezone);
        end = shiftTimeOn(nextDay, dayAfter, shift.endTime, timezone);
      }
      const clipped = clip(start, end, rangeStart, rangeEnd);
      if (clipped) {
        intervals.push(clipped);
      }
    }
    day = nextDay;
  }

  return mergeIntervals(intervals, options);
}

/**
 * Union several window lists (e.g. each pool member's availability) into one
 * disjoint sorted list: time where AT LEAST ONE member is available.
 */
export function unionWindows(
  windowLists: CalendarWindow[][]
): CalendarWindow[] {
  const intervals: { start: number; end: number }[] = [];
  for (const list of windowLists) {
    for (const w of list) {
      intervals.push({ start: w.start, end: w.end });
    }
  }
  return mergeIntervals(intervals);
}

/**
 * Each person's availability from their shift rows: every shift expanded over
 * the range in its own timezone, each a window of its own so it keeps the day
 * it starts on, the one under way at `rangeStart` too. A person with no rows
 * is absent.
 */
export function expandEmployeeShifts(
  rows: (CalendarShiftRow & { employeeId: string; timezone: string })[],
  rangeStart: number,
  rangeEnd: number
): Map<string, CalendarWindow[]> {
  const shiftsByEmployee = new Map<string, Map<string, CalendarShiftRow[]>>();
  for (const row of rows) {
    let byTz = shiftsByEmployee.get(row.employeeId);
    if (!byTz) {
      byTz = new Map();
      shiftsByEmployee.set(row.employeeId, byTz);
    }
    const list = byTz.get(row.timezone) ?? [];
    list.push({
      dayOfWeek: row.dayOfWeek,
      startTime: row.startTime,
      endTime: row.endTime
    });
    byTz.set(row.timezone, list);
  }
  const windowsByEmployee = new Map<string, CalendarWindow[]>();
  for (const [employeeId, byTz] of shiftsByEmployee) {
    // A shift under way at the range's start keeps its start, so it keeps
    // the day it began on.
    const windows = Array.from(byTz.entries())
      .flatMap(([tz, shifts]) =>
        expandCalendar(shifts, rangeStart - DAY_MS, rangeEnd, tz, {
          keepShifts: true
        })
      )
      .filter((window) => window.end > rangeStart);
    windowsByEmployee.set(
      employeeId,
      mergeIntervals(windows, { keepShifts: true })
    );
  }
  return windowsByEmployee;
}

/**
 * Intersect two disjoint, chronologically sorted window lists into the time
 * where BOTH are available (standard two-pointer sweep). Used to clip a
 * person's availability to their machine's open hours — a person can't run a
 * closed machine. Inputs must be disjoint + sorted (as produced by
 * `expandCalendar`/`unionWindows`); the output is too.
 */
export function intersectWindows(
  a: CalendarWindow[],
  b: CalendarWindow[]
): CalendarWindow[] {
  const result: CalendarWindow[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const ai = a[i]!;
    const bj = b[j]!;
    const start = Math.max(ai.start, bj.start);
    const end = Math.min(ai.end, bj.end);
    if (end > start) {
      result.push({ start, end });
    }
    // advance whichever window ends first — the other may still overlap the next
    if (ai.end < bj.end) {
      i++;
    } else {
      j++;
    }
  }
  return result;
}

/**
 * Advance `from` by `durationMs` of IN-WINDOW time, skipping the gaps between
 * windows (non-working time doesn't count). Returns the finish instant, or null
 * when the windows run out before the duration accumulates. A zero (or
 * negative) duration returns `from` unchanged — so an unattended remainder of 0
 * finishes exactly at the attended end.
 */
export function addWorkingTime(
  from: number,
  durationMs: number,
  windows: CalendarWindow[]
): number | null {
  if (durationMs <= 0) {
    return from;
  }
  let remaining = durationMs;
  for (const w of windows) {
    const we = w.end;
    if (we <= from) continue; // window entirely at/behind `from`
    const segStart = Math.max(w.start, from);
    const available = we - segStart;
    if (available >= remaining) {
      return segStart + remaining;
    }
    remaining -= available;
  }
  return null; // windows exhausted before the duration was reached
}

/**
 * Subtract outage intervals from availability windows — pure interval
 * subtraction. Each window is split around every overlapping outage; empty
 * remainders are dropped. Used to remove machine-downtime windows (open
 * maintenance dispatches) from the ladder's resolved windows. Inputs need not
 * be sorted relative to each other; the output preserves window order.
 */
export function subtractIntervals(
  windows: CalendarWindow[],
  outages: CalendarWindow[]
): CalendarWindow[] {
  if (outages.length === 0) {
    return windows.map((w) => ({ start: w.start, end: w.end }));
  }
  const result: CalendarWindow[] = [];
  for (const w of windows) {
    let segments = [{ start: w.start, end: w.end }];
    for (const o of outages) {
      const os = o.start;
      const oe = o.end;
      const next: { start: number; end: number }[] = [];
      for (const seg of segments) {
        if (oe <= seg.start || os >= seg.end) {
          next.push(seg); // no overlap
          continue;
        }
        if (os > seg.start) next.push({ start: seg.start, end: os });
        if (oe < seg.end) next.push({ start: oe, end: seg.end });
      }
      segments = next;
    }
    for (const seg of segments) {
      if (seg.end > seg.start) {
        result.push({ start: seg.start, end: seg.end });
      }
    }
  }
  return result;
}

/**
 * The earliest working instant >= `from` inside `windows`. When `from` already
 * falls inside a window it is returned unchanged; otherwise it snaps forward to
 * the start of the next window (skipping nights/weekends the calendar doesn't
 * cover). Returns `from` when there are no windows at all, or when every window
 * is already behind it — a placeholder marker should never move backward.
 *
 * Used to place NON-BINDING placeholders (unschedulable ops / no-estimate
 * batches) so their "where it would run" bar lands on a working day instead of
 * whatever instant `now` happens to be — a Sunday `now` otherwise draws the
 * marker on the weekend.
 */
export function nextWorkingInstant(
  windows: CalendarWindow[],
  from: number
): number {
  let best: number | null = null;
  for (const w of windows) {
    if (w.start <= from && w.end > from) return from; // already inside a window
    if (w.start > from && (best === null || w.start < best)) best = w.start;
  }
  return best ?? from;
}

export type SlotResult = { start: number; end: number } | null;

/**
 * Find the earliest interval >= earliestStart inside `windows` that
 * accumulates `durationHours` of working time. An operation may span multiple
 * windows (gaps between windows are non-working time and do not count toward
 * the duration). `isFree(start, end)` is consulted per candidate placement;
 * on rejection the walk resumes from `nextTryAfter` (or the next window
 * boundary when absent).
 */
export function findSlot(args: {
  windows: CalendarWindow[];
  durationHours: number;
  earliestStart: number;
  isFree: (
    start: number,
    end: number
  ) => { free: boolean; nextTryAfter?: number };
}): SlotResult {
  const { windows, durationHours, earliestStart, isFree } = args;
  if (windows.length === 0) {
    return null;
  }

  const durationMs = durationHours * HOUR_MS;
  let candidate = earliestStart;

  // Cap iterations as a runaway guard; each iteration advances the candidate.
  for (let guard = 0; guard < 100_000; guard++) {
    // snap candidate into a window
    const windowIndex = windows.findIndex((w) => w.end > candidate);
    if (windowIndex === -1) {
      return null; // horizon exhausted
    }
    const startMs = Math.max(candidate, windows[windowIndex]!.start);

    // accumulate working time across windows from startMs
    let remaining = durationMs;
    let endMs = startMs;
    let i = windowIndex;
    while (remaining > 0) {
      if (i >= windows.length) {
        return null; // cannot fit before the end of the horizon
      }
      const wi = windows[i]!;
      const from = i === windowIndex ? startMs : wi.start;
      const available = wi.end - from;
      if (available >= remaining) {
        endMs = from + remaining;
        remaining = 0;
      } else {
        remaining -= Math.max(available, 0);
        i++;
      }
    }

    const check = isFree(startMs, endMs);
    if (check.free) {
      return { start: startMs, end: endMs };
    }

    // advance: explicit hint, else the next window boundary
    let next = check.nextTryAfter ?? null;
    if (next === null || next <= candidate) {
      const nextBoundary = windows.map((w) => w.start).find((b) => b > startMs);
      next = nextBoundary ?? null;
      if (next === null) {
        return null;
      }
    }
    candidate = next;
  }

  return null;
}

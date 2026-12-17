// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Pure helpers for people-assignment (manning board) scheduling inputs.
 * No DB imports — covered by people-utils.test.ts.
 *
 * Date keys are local calendar dates ("YYYY-MM-DD") in the company/location
 * timezone; availability windows are UTC instants (CalendarWindow).
 */
import type { CalendarWindow } from "./calendar-utils.ts";
import { DAY_MS, HOUR_MS, localDayOf } from "./date-utils.ts";

/** A manning-board row: person assigned at a work center for a date. */
export type PeopleAssignmentRow = {
  workCenterId: string;
  employeeId: string;
  /** YYYY-MM-DD */
  date: string;
  shiftId: string | null;
  /** authorized extra hours on top of the shift for this station/date */
  overtimeHours?: number;
  /** partial-day hours at this station; null/undefined = the whole shift */
  hours?: number | null;
};

/** Person out for a date (shift-scoped absences count as the whole day). */
export type PeopleAbsenceRow = {
  employeeId: string;
  /** YYYY-MM-DD */
  date: string;
  shiftId: string | null;
};

/** Part of one window (`source`, its index) on one day. */
type DaySegment = {
  start: number;
  end: number;
  dateKey: string;
  source: number;
};

/** Split a window at local-midnight boundaries into per-day segments. */
function splitWindowByLocalDays(
  window: CalendarWindow,
  timeZone: string,
  source: number
): DaySegment[] {
  const segments: DaySegment[] = [];
  let cursor = window.start;
  // Guard against pathological loops on broken tz data: a window never spans
  // more than ~10 years of days in practice
  let guard = 0;
  while (cursor < window.end && guard++ < 4000) {
    const { dateKey, end: nextMidnight } = localDayOf(cursor, timeZone);
    const segmentEnd = nextMidnight < window.end ? nextMidnight : window.end;
    if (segmentEnd > cursor) {
      segments.push({ start: cursor, end: segmentEnd, dateKey, source });
    }
    cursor = segmentEnd;
  }
  return segments;
}

/**
 * A person's window by the day the roster dates it. A shift belongs to the day
 * it starts, its hours past midnight too. A person's shifts are windows of
 * their own (`expandEmployeeShifts`); a run longer than a day is a calendar
 * with no shifts, so the clock splits it.
 */
function splitWindowByRosterDays(
  window: CalendarWindow,
  timeZone: string,
  source: number
): DaySegment[] {
  if (window.end - window.start > DAY_MS) {
    return splitWindowByLocalDays(window, timeZone, source);
  }
  const { dateKey } = localDayOf(window.start, timeZone);
  return [{ start: window.start, end: window.end, dateKey, source }];
}

/**
 * Re-join the kept segments of each window. Two windows that touch stay two:
 * each shift keeps the day it starts.
 */
function mergeSegments(segments: DaySegment[]): CalendarWindow[] {
  const result: CalendarWindow[] = [];
  let prevSource = -1;
  for (const segment of segments) {
    const prev = result[result.length - 1];
    if (prev && prevSource === segment.source && prev.end === segment.start) {
      prev.end = segment.end;
    } else {
      result.push({ start: segment.start, end: segment.end });
    }
    prevSource = segment.source;
  }
  return result;
}

/**
 * people rows -> workCenterId -> dateKey -> employeeIds.
 * Callers should exclude absent people from `rows` first.
 */
export function buildPeopleByWorkCenter(
  rows: PeopleAssignmentRow[]
): Map<string, Map<string, string[]>> {
  const map = new Map<string, Map<string, string[]>>();
  for (const row of rows) {
    let byDate = map.get(row.workCenterId);
    if (!byDate) {
      byDate = new Map();
      map.set(row.workCenterId, byDate);
    }
    let employees = byDate.get(row.date);
    if (!employees) {
      employees = [];
      byDate.set(row.date, employees);
    }
    if (!employees.includes(row.employeeId)) {
      employees.push(row.employeeId);
    }
  }
  return map;
}

/**
 * employeeId -> dateKey -> the set of work centers the person is assigned at
 * that day. The manning board read: a person on the board that day is
 * "committed" to those stations. Empty when the board is blank (no
 * assignments in the horizon), which keeps blank-board scheduling identical to
 * pre-people behavior. Derived from the same rows as buildPeopleByWorkCenter
 * (absent people already removed by the caller).
 */
export function buildAssignmentsByEmployee(
  peopleByWorkCenter: Map<string, Map<string, string[]>>
): Map<string, Map<string, Set<string>>> {
  const map = new Map<string, Map<string, Set<string>>>();
  for (const [workCenterId, byDate] of peopleByWorkCenter) {
    for (const [dateKey, employeeIds] of byDate) {
      for (const employeeId of employeeIds) {
        let byDateForEmployee = map.get(employeeId);
        if (!byDateForEmployee) {
          byDateForEmployee = new Map();
          map.set(employeeId, byDateForEmployee);
        }
        let stations = byDateForEmployee.get(dateKey);
        if (!stations) {
          stations = new Set();
          byDateForEmployee.set(dateKey, stations);
        }
        stations.add(workCenterId);
      }
    }
  }
  return map;
}

/**
 * absence rows -> employeeId -> Set of absent dateKeys.
 * v1: a shift-scoped absence counts as the whole day.
 */
export function buildAbsencesByEmployee(
  rows: PeopleAbsenceRow[]
): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>();
  for (const row of rows) {
    let dates = map.get(row.employeeId);
    if (!dates) {
      dates = new Set();
      map.set(row.employeeId, dates);
    }
    dates.add(row.date);
  }
  return map;
}

/**
 * Remove the parts of an availability-window list that fall on the given local
 * dates. Empty `dates` returns the input untouched (byte-identical windows).
 * A calendar day off (a holiday), not a person's absence from a shift.
 */
export function subtractDates(
  windows: CalendarWindow[],
  dates: Set<string>,
  timeZone: string
): CalendarWindow[] {
  if (dates.size === 0) return windows;
  const kept: DaySegment[] = [];
  for (const [index, window] of windows.entries()) {
    for (const segment of splitWindowByLocalDays(window, timeZone, index)) {
      if (!dates.has(segment.dateKey)) {
        kept.push(segment);
      }
    }
  }
  return mergeSegments(kept);
}

/** A company holiday is a day off for every person, on top of their own absences. */
export function withHolidays(
  absentByEmployee: Map<string, Set<string>>,
  employeeIds: string[],
  holidayDates: Set<string>
): Map<string, Set<string>> {
  if (holidayDates.size === 0) return absentByEmployee;
  const result = new Map<string, Set<string>>();
  for (const [employeeId, dates] of absentByEmployee) {
    result.set(employeeId, new Set(dates));
  }
  for (const employeeId of employeeIds) {
    const dates = result.get(employeeId) ?? new Set<string>();
    for (const date of holidayDates) dates.add(date);
    result.set(employeeId, dates);
  }
  return result;
}

/**
 * Remove the shifts of an employee's absent dates from their availability.
 * Empty `absentDates` returns the input untouched (empty-board / no-absence
 * guarantee: byte-identical windows).
 */
export function subtractAbsences(
  windows: CalendarWindow[],
  absentDates: Set<string>,
  timeZone: string
): CalendarWindow[] {
  if (absentDates.size === 0) return windows;
  return mergeSegments(
    windows
      .flatMap((window, index) =>
        splitWindowByRosterDays(window, timeZone, index)
      )
      .filter((segment) => !absentDates.has(segment.dateKey))
  );
}

/**
 * employeeId -> dateKey -> authorized overtime hours that day.
 *
 * Overtime is a property of the person's DAY, not of a station: 2h of overtime
 * is 2h however many stations they split across. The column lives on every
 * assignment row (writers stamp the same day value on each), so this takes the
 * MAX across a day's rows rather than summing them — summing would multiply a
 * split person's overtime by their station count.
 * Callers should exclude absent people's rows first.
 */
export function buildOvertimeByEmployee(
  rows: PeopleAssignmentRow[]
): Map<string, Map<string, number>> {
  const map = new Map<string, Map<string, number>>();
  for (const row of rows) {
    const overtime = row.overtimeHours ?? 0;
    if (overtime <= 0) continue;
    let byDate = map.get(row.employeeId);
    if (!byDate) {
      byDate = new Map();
      map.set(row.employeeId, byDate);
    }
    byDate.set(row.date, Math.max(byDate.get(row.date) ?? 0, overtime));
  }
  return map;
}

/**
 * Authorized overtime = a longer day: each overtime date's LAST window is
 * extended by that day's hours, up to the start of the person's next shift. Dates where the person has no window (absent, not
 * working) get no extension. Empty map returns the input untouched.
 */
export function extendWindowsByOvertime(
  windows: CalendarWindow[],
  overtimeByDate: Map<string, number>,
  timeZone: string
): CalendarWindow[] {
  if (overtimeByDate.size === 0) return windows;

  const lastWindowIndexByDate = new Map<string, number>();
  windows.forEach((window, index) => {
    const { dateKey } = splitWindowByRosterDays(window, timeZone, index).at(
      -1
    )!;
    const current = lastWindowIndexByDate.get(dateKey);
    if (current === undefined || window.end > windows[current]!.end) {
      lastWindowIndexByDate.set(dateKey, index);
    }
  });

  const extended = windows.map((window) => ({ ...window }));
  for (const [dateKey, hours] of overtimeByDate) {
    const index = lastWindowIndexByDate.get(dateKey);
    if (hours > 0 && index !== undefined) {
      const window = extended[index]!;
      // Up to the next shift at most: its hours are that shift's already.
      const next = windows
        .filter((other) => other.start >= window.end)
        .reduce((first, other) => Math.min(first, other.start), Infinity);
      window.end = Math.min(window.end + hours * HOUR_MS, next);
    }
  }
  return extended.sort((a, b) => a.start - b.start);
}

/** One station's share of a person's day, in row order. */
export type PeopleDayRow = { workCenterId: string; hours: number | null };

/**
 * employeeId -> dateKey -> that day's station rows in input order (the
 * provider orders rows deterministically, so "the first rows get the first
 * hours" is stable across runs). A station holds one entry per day: its rows
 * on that day (one per shift) merge, hours adding and a whole-shift row
 * absorbing the rest, so no share of the day is left with no station.
 */
export function buildPeopleBudgets(
  rows: PeopleAssignmentRow[]
): Map<string, Map<string, PeopleDayRow[]>> {
  const map = new Map<string, Map<string, PeopleDayRow[]>>();
  for (const row of rows) {
    let byDate = map.get(row.employeeId);
    if (!byDate) {
      byDate = new Map();
      map.set(row.employeeId, byDate);
    }
    let dayRows = byDate.get(row.date);
    if (!dayRows) {
      dayRows = [];
      byDate.set(row.date, dayRows);
    }
    const hours = row.hours ?? null;
    const station = dayRows.find(
      (dayRow) => dayRow.workCenterId === row.workCenterId
    );
    if (station) {
      station.hours =
        station.hours === null || hours === null ? null : station.hours + hours;
      continue;
    }
    dayRows.push({ workCenterId: row.workCenterId, hours });
  }
  return map;
}

/**
 * A member's availability AT ONE STATION: windows clipped to their assigned
 * dates there and, on split days, to their hours budget at that station.
 * The day's attended time is dealt out sequentially: rows with hours first,
 * in row order, then the whole-shift rows, which share what is left equally.
 * No station's hours depend on where a whole-shift row sorts. A sole
 * whole-shift row keeps the full day, so
 * unsplit boards behave exactly as before.
 */
export function clipWindowsToStation(
  windows: CalendarWindow[],
  workCenterId: string,
  dates: Set<string>,
  dayRowsByDate: Map<string, PeopleDayRow[]> | undefined,
  timeZone: string
): CalendarWindow[] {
  if (dates.size === 0) return [];

  // chronological day segments, grouped per local date
  const segmentsByDate = new Map<string, DaySegment[]>();
  for (const [index, window] of windows.entries()) {
    for (const segment of splitWindowByRosterDays(window, timeZone, index)) {
      if (!dates.has(segment.dateKey)) continue;
      const list = segmentsByDate.get(segment.dateKey) ?? [];
      list.push(segment);
      segmentsByDate.set(segment.dateKey, list);
    }
  }

  const kept: DaySegment[] = [];
  for (const [dateKey, segments] of segmentsByDate) {
    segments.sort((a, b) => a.start - b.start);
    const dayRows = dayRowsByDate?.get(dateKey);
    const isWholeDay =
      !dayRows || (dayRows.length === 1 && dayRows[0]!.hours === null);
    if (isWholeDay) {
      kept.push(...segments);
      continue;
    }

    // this station's slice: rows with hours in order, then whole-shift rows
    const timed = dayRows.filter((row) => row.hours !== null);
    const wholeShift = dayRows.filter((row) => row.hours === null);
    const own = dayRows.find((row) => row.workCenterId === workCenterId);
    if (!own) {
      // dates come from this station's rows, so this shouldn't happen —
      // fall back to the whole day rather than silently dropping the person
      kept.push(...segments);
      continue;
    }
    const timedMs = (rows: PeopleDayRow[]) =>
      rows.reduce((sum, row) => sum + (row.hours ?? 0) * HOUR_MS, 0);
    let offsetMs: number;
    let budgetMs: number;
    if (own.hours !== null) {
      offsetMs = timedMs(timed.slice(0, timed.indexOf(own)));
      budgetMs = own.hours * HOUR_MS;
    } else {
      const dayMs = segments.reduce((sum, s) => sum + (s.end - s.start), 0);
      const shareMs = Math.max(0, dayMs - timedMs(timed)) / wholeShift.length;
      const index = wholeShift.indexOf(own);
      offsetMs = timedMs(timed) + index * shareMs;
      // the last whole-shift row takes the rest of the day
      budgetMs =
        index === wholeShift.length - 1 ? Number.POSITIVE_INFINITY : shareMs;
    }

    let toSkip = offsetMs;
    let toKeep = budgetMs;
    for (const segment of segments) {
      const lengthMs = segment.end - segment.start;
      if (toSkip >= lengthMs) {
        toSkip -= lengthMs;
        continue;
      }
      if (toKeep <= 0) break;
      const startMs = segment.start + toSkip;
      toSkip = 0;
      const takeMs = Math.min(segment.end - startMs, toKeep);
      if (takeMs > 0) {
        kept.push({
          start: startMs,
          end: startMs + takeMs,
          dateKey,
          source: segment.source
        });
        toKeep -= takeMs;
      }
    }
  }

  kept.sort((a, b) => a.start - b.start);
  return mergeSegments(kept);
}

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { parseAbsolute } from "@internationalized/date";
import { expect, it } from "vitest";
import {
  expandCalendar,
  findSlot,
  nextWorkingInstant
} from "./calendar-utils.ts";

const utc = (iso: string) => parseAbsolute(iso, "UTC").toDate().getTime();

// 2026-01-05 is a Monday
const RANGE_START = utc("2026-01-05T00:00:00Z");
const RANGE_END = utc("2026-01-12T00:00:00Z");

const weekdayShifts = [1, 2, 3, 4, 5].map((dayOfWeek) => ({
  dayOfWeek,
  startTime: "08:00",
  endTime: "16:00"
}));

it("nextWorkingInstant: a weekend instant snaps to the next window start", () => {
  // Two weekdays, Fri 01-09 then Mon 01-12 — the weekend gap is uncovered.
  const windows = expandCalendar(
    weekdayShifts,
    utc("2026-01-09T00:00:00Z"),
    utc("2026-01-13T00:00:00Z")
  );
  const sunday = utc("2026-01-11T15:00:00Z");
  // Snaps forward to Monday 01-12's 08:00 window start.
  expect(nextWorkingInstant(windows, sunday)).toEqual(
    utc("2026-01-12T08:00:00Z")
  );
});

it("nextWorkingInstant: an instant already inside a window is unchanged", () => {
  const windows = expandCalendar(weekdayShifts, RANGE_START, RANGE_END);
  const monday10 = utc("2026-01-05T10:00:00Z");
  expect(nextWorkingInstant(windows, monday10)).toEqual(monday10);
});

it("nextWorkingInstant: no window ahead leaves the instant untouched", () => {
  const windows = expandCalendar(weekdayShifts, RANGE_START, RANGE_END);
  // After the last Friday window, nothing follows — never move backward.
  const afterHorizon = utc("2026-01-31T15:00:00Z");
  expect(nextWorkingInstant(windows, afterHorizon)).toEqual(afterHorizon);
  expect(nextWorkingInstant([], afterHorizon)).toEqual(afterHorizon);
});

it("expandCalendar: overnight shift rolls into the next day", () => {
  const windows = expandCalendar(
    [{ dayOfWeek: 1, startTime: "22:00", endTime: "06:00" }],
    RANGE_START,
    RANGE_END
  );

  expect(windows.length).toBe(1);
  expect(windows[0]?.start).toEqual(utc("2026-01-05T22:00:00.000Z"));
  expect(windows[0]?.end).toEqual(utc("2026-01-06T06:00:00.000Z"));
});

it("expandCalendar: empty shifts => one 24x7 window (always available)", () => {
  const windows = expandCalendar([], RANGE_START, RANGE_END);
  expect(windows.length).toBe(1);
  expect(windows[0]?.start).toEqual(RANGE_START);
  expect(windows[0]?.end).toEqual(RANGE_END);
});

// Two weeks of weekday windows for slot-walking tests
const weekdayWindows = expandCalendar(
  weekdayShifts,
  RANGE_START,
  utc("2026-01-19T00:00:00Z")
);

it("findSlot: returns null when the horizon is exhausted", () => {
  const slot = findSlot({
    windows: weekdayWindows,
    durationHours: 500, // cannot fit in two weeks of 8h days
    earliestStart: utc("2026-01-05T08:00:00Z"),
    isFree: () => ({ free: true })
  });

  expect(slot).toBeNull();
});

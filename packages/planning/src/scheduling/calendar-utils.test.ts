// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  CalendarDateTime,
  fromAbsolute,
  parseAbsolute
} from "@internationalized/date";
import { assert, expect, it } from "vitest";
import {
  expandCalendar,
  expandEmployeeShifts,
  findSlot,
  nextWorkingInstant,
  unionWindows
} from "./calendar-utils.ts";

const utc = (iso: string) => parseAbsolute(iso, "UTC").toDate().getTime();
const parse = (date: string) =>
  date.split("-").map(Number) as [number, number, number];
const iso = (ms: number) => fromAbsolute(ms, "UTC").toAbsoluteString();

// 2026-01-05 is a Monday
const RANGE_START = utc("2026-01-05T00:00:00Z");
const RANGE_END = utc("2026-01-12T00:00:00Z");

const weekdayShifts = [1, 2, 3, 4, 5].map((dayOfWeek) => ({
  dayOfWeek,
  startTime: "08:00",
  endTime: "16:00"
}));

it("expandCalendar: weekly pattern produces one window per matching day", () => {
  const windows = expandCalendar(weekdayShifts, RANGE_START, RANGE_END);

  expect(windows.length).toBe(5); // Mon-Fri, weekend excluded
  expect(windows[0]?.start).toEqual(utc("2026-01-05T08:00:00.000Z"));
  expect(windows[0]?.end).toEqual(utc("2026-01-05T16:00:00.000Z"));
  expect(windows[4]?.start).toEqual(utc("2026-01-09T08:00:00.000Z"));
});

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

it("expandCalendar: overlapping shift rows merge into one window", () => {
  const windows = expandCalendar(
    [
      { dayOfWeek: 1, startTime: "08:00", endTime: "12:00" },
      { dayOfWeek: 1, startTime: "11:00", endTime: "16:00" }
    ],
    RANGE_START,
    RANGE_END
  );

  expect(windows.length).toBe(1);
  expect(windows[0]?.start).toEqual(utc("2026-01-05T08:00:00.000Z"));
  expect(windows[0]?.end).toEqual(utc("2026-01-05T16:00:00.000Z"));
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

it("expandCalendar: timezone shifts resolve to correct UTC across DST", () => {
  // US DST spring-forward 2026-03-08. New York is UTC-5 before, UTC-4 after.
  const windows = expandCalendar(
    weekdayShifts,
    utc("2026-03-05T00:00:00Z"),
    utc("2026-03-12T00:00:00Z"),
    "America/New_York"
  );

  const thu = windows.find((w) => iso(w.start).startsWith("2026-03-05"));
  const tue = windows.find((w) => iso(w.start).startsWith("2026-03-10"));
  assert(thu && tue);
  expect(thu.start).toEqual(utc("2026-03-05T13:00:00.000Z")); // UTC-5
  expect(tue.start).toEqual(utc("2026-03-10T12:00:00.000Z")); // UTC-4
});

it.each([
  ["forward", "2026-03-08", "12:00", "20:00"], // a 23-hour day, UTC-4 by 08:00
  ["back", "2026-11-01", "13:00", "21:00"] // a 25-hour day, UTC-5 by 08:00
])(
  "expandCalendar: a shift on the day the clocks go %s keeps its local hours",
  (_direction, date, startUtc, endUtc) => {
    // Sunday in New York; the change at 02:00 moves every later hour of the day
    const windows = expandCalendar(
      [{ dayOfWeek: 0, startTime: "08:00", endTime: "16:00" }],
      utc(`${date}T00:00:00Z`),
      utc(`${date}T23:59:59Z`),
      "America/New_York"
    );
    expect(windows).toEqual([
      {
        start: utc(`${date}T${startUtc}:00Z`),
        end: utc(`${date}T${endUtc}:00Z`)
      }
    ]);
  }
);

it("expandCalendar: a shift ending at 24:00 ends when the next day begins, clock change or not", () => {
  const timeZone = "America/New_York";
  // Saturday 7 March 2026 is a normal day; the clocks go forward on Sunday 8 March.
  const local = (date: string, hour: number) =>
    new CalendarDateTime(...parse(date), hour).toDate(timeZone).getTime();
  const expand = (dayOfWeek: number, startTime: string) =>
    expandCalendar(
      [{ dayOfWeek, startTime, endTime: "24:00" }],
      utc("2026-03-07T00:00:00Z"),
      utc("2026-03-10T00:00:00Z"),
      timeZone
    );

  expect(expand(6, "00:00")).toEqual([
    { start: local("2026-03-07", 0), end: local("2026-03-08", 0) }
  ]);
  expect(expand(6, "22:00")).toEqual([
    { start: local("2026-03-07", 22), end: local("2026-03-08", 0) }
  ]);
  // the 23-hour day
  expect(expand(0, "00:00")).toEqual([
    { start: local("2026-03-08", 0), end: local("2026-03-09", 0) }
  ]);
});

it("expandEmployeeShifts: each shift keeps the hours of its own location's time zone", () => {
  // the same 08:00 to 16:00 Monday shift at a New York and a London location
  const windows = expandEmployeeShifts(
    ["America/New_York", "Europe/London"].map((timezone) => ({
      employeeId: "ann",
      timezone,
      dayOfWeek: 1,
      startTime: "08:00",
      endTime: "16:00"
    })),
    RANGE_START,
    RANGE_END
  ).get("ann");
  expect(windows).toEqual([
    { start: utc("2026-01-05T08:00:00Z"), end: utc("2026-01-05T16:00:00Z") },
    { start: utc("2026-01-05T16:00:00Z"), end: utc("2026-01-05T21:00:00Z") }
  ]);
});

it("unionWindows: merges member availability into disjoint windows", () => {
  const a = [
    { start: utc("2026-01-05T08:00:00Z"), end: utc("2026-01-05T12:00:00Z") }
  ];
  const b = [
    { start: utc("2026-01-05T10:00:00Z"), end: utc("2026-01-05T16:00:00Z") },
    { start: utc("2026-01-06T08:00:00Z"), end: utc("2026-01-06T12:00:00Z") }
  ];

  const union = unionWindows([a, b]);
  expect(union.length).toBe(2);
  expect(union[0]?.start).toEqual(utc("2026-01-05T08:00:00.000Z"));
  expect(union[0]?.end).toEqual(utc("2026-01-05T16:00:00.000Z"));
  expect(union[1]?.start).toEqual(utc("2026-01-06T08:00:00.000Z"));
});

// Two weeks of weekday windows for slot-walking tests
const weekdayWindows = expandCalendar(
  weekdayShifts,
  RANGE_START,
  utc("2026-01-19T00:00:00Z")
);

it("findSlot: places at earliestStart when free", () => {
  const slot = findSlot({
    windows: weekdayWindows,
    durationHours: 4,
    earliestStart: utc("2026-01-05T09:00:00Z"),
    isFree: () => ({ free: true })
  });

  assert(slot);
  expect(slot.start).toEqual(utc("2026-01-05T09:00:00.000Z"));
  expect(slot.end).toEqual(utc("2026-01-05T13:00:00.000Z"));
});

it("findSlot: accumulates working time across windows (gap does not count)", () => {
  // 10h starting Fri 08:00: 8h Friday + 2h Monday (weekend is a gap)
  const slot = findSlot({
    windows: weekdayWindows,
    durationHours: 10,
    earliestStart: utc("2026-01-09T08:00:00Z"),
    isFree: () => ({ free: true })
  });

  assert(slot);
  expect(slot.start).toEqual(utc("2026-01-09T08:00:00.000Z"));
  expect(slot.end).toEqual(utc("2026-01-12T10:00:00.000Z"));
});

it("findSlot: honors nextTryAfter rejection hints", () => {
  const busyUntil = utc("2026-01-05T12:00:00Z");
  const slot = findSlot({
    windows: weekdayWindows,
    durationHours: 2,
    earliestStart: utc("2026-01-05T08:00:00Z"),
    isFree: (start) =>
      start < busyUntil
        ? { free: false, nextTryAfter: busyUntil }
        : { free: true }
  });

  assert(slot);
  expect(slot.start).toEqual(utc("2026-01-05T12:00:00.000Z"));
});

it("findSlot: returns null when the horizon is exhausted", () => {
  const slot = findSlot({
    windows: weekdayWindows,
    durationHours: 500, // cannot fit in two weeks of 8h days
    earliestStart: utc("2026-01-05T08:00:00Z"),
    isFree: () => ({ free: true })
  });

  expect(slot).toBeNull();
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { CalendarDate, parseDate } from "@internationalized/date";
import { describe, expect, it } from "vitest";
import { datetime, startOfPlanningWeek } from "./datetime";

describe("datetime.businessDay", () => {
  it("assigns a late-evening US instant to the previous UTC day", () => {
    // 2026-02-01T04:59Z is still Jan 31 in Chicago (UTC-6)
    expect(
      datetime.businessDay("2026-02-01T04:59:00Z", "America/Chicago").toString()
    ).toBe("2026-01-31");
    expect(datetime.businessDay("2026-02-01T04:59:00Z", "UTC").toString()).toBe(
      "2026-02-01"
    );
  });

  it("assigns an early-morning UTC instant to the next day east of UTC", () => {
    // 23:30Z is already the next day in Tokyo (UTC+9)
    expect(
      datetime.businessDay("2026-08-04T23:30:00Z", "Asia/Tokyo").toString()
    ).toBe("2026-08-05");
  });

  it("handles DST transitions", () => {
    // US spring forward 2026-03-08: 07:30Z = 01:30 CST (UTC-6), same calendar day
    expect(
      datetime.businessDay("2026-03-08T07:30:00Z", "America/Chicago").toString()
    ).toBe("2026-03-08");
    // After the jump the offset is -5; 04:30Z on Mar 9 is still Mar 8 23:30 CDT
    expect(
      datetime.businessDay("2026-03-09T04:30:00Z", "America/Chicago").toString()
    ).toBe("2026-03-08");
  });
});

describe("datetime.today / datetime.now", () => {
  it("differ across the date line at the right moments", () => {
    // Can't pin the wall clock in a unit test, but the invariant holds always:
    // Pacific/Kiritimati (UTC+14) and Pacific/Niue (UTC-11) are 25h apart, so
    // they are never on the same calendar day.
    const east = datetime.today("Pacific/Kiritimati");
    const west = datetime.today("Pacific/Niue");
    expect(east.compare(west)).toBeGreaterThan(0);
  });

  it("now() carries the requested timezone", () => {
    expect(datetime.now("America/Chicago").timeZone).toBe("America/Chicago");
  });
});

describe("datetime.timestamp", () => {
  it("returns a UTC instant string", () => {
    expect(datetime.timestamp()).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
  });
});

// DST is where "derive the day in a tz" and "construct an instant from a wall
// time" diverge. Scheduling a job for a specific local start time in a
// DST-enabled zone is the canonical stress case: the wall time may not exist
// (spring-forward gap), may exist twice (fall-back overlap), or — in zones
// that transition AT midnight — the day boundary itself may be skipped.
describe("DST and exotic-zone stress", () => {
  const wb = (tz: string, y: number, m: number, d: number) =>
    datetime.weekBounds(tz, 0, new CalendarDate(y, m, d));
  const hours = (b: { from: string; to: string }) =>
    (Date.parse(b.to) + 1 - Date.parse(b.from)) / 3600000;

  it("half-hour DST shift yields a 167.5h week (Australia/Lord_Howe)", () => {
    // Lord Howe shifts +10:30 → +11:00 on 2026-10-04.
    expect(hours(wb("Australia/Lord_Howe", 2026, 10, 4))).toBe(167.5);
  });

  it("handles 45-minute offsets (Asia/Kathmandu, +05:45)", () => {
    expect(
      datetime.businessDay("2026-08-05T18:14:00Z", "Asia/Kathmandu").toString()
    ).toBe("2026-08-05");
    expect(
      datetime.businessDay("2026-08-05T18:16:00Z", "Asia/Kathmandu").toString()
    ).toBe("2026-08-06");
  });
});

describe("startOfPlanningWeek", () => {
  // 2026-11-01 is a Sunday.
  it.each([
    ["2026-11-01", "Sunday", "2026-11-01"],
    ["2026-11-07", "Sunday", "2026-11-01"],
    ["2026-11-08", "Sunday", "2026-11-08"],
    ["2026-11-01", "Monday", "2026-10-26"],
    ["2026-11-02", "Monday", "2026-11-02"],
    ["2026-11-08", "Monday", "2026-11-02"]
  ] as const)("puts %s in the %s week of %s", (date, startDay, start) => {
    expect(startOfPlanningWeek(parseDate(date), startDay).toString()).toBe(
      start
    );
  });

  it("starts the Monday week on the Monday of the ISO week", () => {
    const date = parseDate("2027-01-01");
    const start = startOfPlanningWeek(date, "Monday");
    expect(datetime.weekNumber(start)).toBe(datetime.weekNumber(date));
  });
});

describe("datetime.weekNumber", () => {
  it.each([
    ["2026-01-01", 1],
    ["2026-08-05", 32],
    // the last days of a year can be in week 1 of the next...
    ["2024-12-30", 1],
    // ...and the first days in week 52 or 53 of the one before
    ["2020-12-31", 53],
    ["2021-01-03", 53],
    ["2021-01-04", 1],
    ["2022-01-02", 52],
    ["2027-01-01", 53]
  ])("%s is in ISO week %i", (day, week) => {
    expect(datetime.weekNumber(parseDate(day))).toBe(week);
  });
});

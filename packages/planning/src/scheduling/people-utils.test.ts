// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { CalendarDateTime } from "@internationalized/date";
import { describe, expect, it } from "vitest";
import { type CalendarWindow, expandEmployeeShifts } from "./calendar-utils.ts";
import {
  buildAbsencesByEmployee,
  buildAssignmentsByEmployee,
  buildOvertimeByEmployee,
  buildPeopleBudgets,
  buildPeopleByWorkCenter,
  clipWindowsToStation,
  extendWindowsByOvertime,
  subtractAbsences,
  subtractDates,
  withHolidays
} from "./people-utils.ts";

const TZ = "America/Chicago"; // UTC-6 (CST) / UTC-5 (CDT)

// January (CST, UTC-6): local midnight = 06:00Z
const jan6amUTC = (day: number, hour = 0) =>
  new CalendarDateTime(2026, 1, day, hour).toDate("UTC").getTime();

const win = (start: number, end: number): CalendarWindow => ({ start, end });

const winTimes = (windows: CalendarWindow[]) =>
  windows.map((w) => [w.start, w.end]);

it("subtractAbsences with an empty set returns the input untouched", () => {
  const windows = [win(jan6amUTC(15, 14), jan6amUTC(15, 22))];
  const result = subtractAbsences(windows, new Set(), TZ);
  expect(result).toBe(windows); // same reference — zero behavior change
});

it("subtractAbsences removes exactly the absent local day", () => {
  // Two local 8h day-shifts (08:00-16:00 CST = 14:00-22:00Z), Jan 15 + Jan 16
  const windows = [
    win(jan6amUTC(15, 14), jan6amUTC(15, 22)),
    win(jan6amUTC(16, 14), jan6amUTC(16, 22))
  ];
  const result = subtractAbsences(windows, new Set(["2026-01-15"]), TZ);
  expect(winTimes(result)).toEqual([[jan6amUTC(16, 14), jan6amUTC(16, 22)]]);
});

it("subtractAbsences splits a multi-day window at local midnight", () => {
  // A window spanning Jan 15 12:00Z .. Jan 17 12:00Z; Jan 16 absent (local)
  const windows = [win(jan6amUTC(15, 12), jan6amUTC(17, 12))];
  const result = subtractAbsences(windows, new Set(["2026-01-16"]), TZ);
  // Local midnights are at 06:00Z: keep [15@12Z, 16@06Z) and [17@06Z, 17@12Z)
  expect(winTimes(result)).toEqual([
    [jan6amUTC(15, 12), jan6amUTC(16, 6)],
    [jan6amUTC(17, 6), jan6amUTC(17, 12)]
  ]);
});

it("buildPeopleByWorkCenter groups by work center and date, deduped", () => {
  const map = buildPeopleByWorkCenter([
    {
      workCenterId: "wc1",
      employeeId: "e1",
      date: "2026-01-15",
      shiftId: null
    },
    {
      workCenterId: "wc1",
      employeeId: "e2",
      date: "2026-01-15",
      shiftId: null
    },
    {
      workCenterId: "wc1",
      employeeId: "e1",
      date: "2026-01-15",
      shiftId: "s1"
    },
    { workCenterId: "wc2", employeeId: "e1", date: "2026-01-16", shiftId: null }
  ]);
  expect(map.get("wc1")?.get("2026-01-15")).toEqual(["e1", "e2"]);
  expect(map.get("wc2")?.get("2026-01-16")).toEqual(["e1"]);
  expect(map.get("wc2")?.get("2026-01-15")).toEqual(undefined);
});

it("buildAbsencesByEmployee collects dates per person", () => {
  const map = buildAbsencesByEmployee([
    { employeeId: "e1", date: "2026-01-15", shiftId: null },
    { employeeId: "e1", date: "2026-01-16", shiftId: "s1" },
    { employeeId: "e2", date: "2026-01-15", shiftId: null }
  ]);
  expect(map.get("e1")).toEqual(new Set(["2026-01-15", "2026-01-16"]));
  expect(map.get("e2")).toEqual(new Set(["2026-01-15"]));
});

it("buildOvertimeByEmployee takes the day's max, never summing stations", () => {
  const map = buildOvertimeByEmployee([
    // prettier-ignore
    {
      workCenterId: "wc1",
      employeeId: "e1",
      date: "2026-01-15",
      shiftId: null,
      overtimeHours: 2
    },
    // prettier-ignore
    {
      workCenterId: "wc2",
      employeeId: "e1",
      date: "2026-01-15",
      shiftId: null,
      overtimeHours: 1
    },
    // prettier-ignore
    {
      workCenterId: "wc1",
      employeeId: "e1",
      date: "2026-01-16",
      shiftId: null,
      overtimeHours: 0
    },
    { workCenterId: "wc1", employeeId: "e2", date: "2026-01-15", shiftId: null }
  ]);
  // overtime lengthens the DAY — splitting across stations must not multiply it
  expect(map.get("e1")?.get("2026-01-15")).toBe(2);
  expect(map.get("e1")?.get("2026-01-16")).toEqual(undefined);
  expect(map.get("e2")).toEqual(undefined);
});

it("buildOvertimeByEmployee counts a day value stamped on every row once", () => {
  // exactly what setPeopleDay / setPeopleOvertimeBulk write: the same day value
  // on each of the day's station rows
  const map = buildOvertimeByEmployee([
    // prettier-ignore
    {
      workCenterId: "wc1",
      employeeId: "e1",
      date: "2026-01-15",
      shiftId: null,
      overtimeHours: 2
    },
    // prettier-ignore
    {
      workCenterId: "wc2",
      employeeId: "e1",
      date: "2026-01-15",
      shiftId: null,
      overtimeHours: 2
    },
    // prettier-ignore
    {
      workCenterId: "wc3",
      employeeId: "e1",
      date: "2026-01-15",
      shiftId: null,
      overtimeHours: 2
    }
  ]);
  expect(map.get("e1")?.get("2026-01-15")).toBe(2);
});

it("extendWindowsByOvertime with no overtime returns the input untouched", () => {
  const windows = [win(jan6amUTC(15, 14), jan6amUTC(15, 22))];
  expect(extendWindowsByOvertime(windows, new Map(), TZ)).toBe(windows);
});

it("extendWindowsByOvertime lengthens the right day's last window", () => {
  const windows = [
    win(jan6amUTC(15, 14), jan6amUTC(15, 22)), // Jan 15: 8am-4pm local
    win(jan6amUTC(16, 14), jan6amUTC(16, 22)) // Jan 16
  ];
  const result = extendWindowsByOvertime(
    windows,
    new Map([["2026-01-15", 2]]),
    TZ
  );
  expect(winTimes(result)).toEqual([
    [jan6amUTC(15, 14), jan6amUTC(16, 0)],
    [jan6amUTC(16, 14), jan6amUTC(16, 22)]
  ]);
  // input untouched
  expect(windows[0]?.end).toEqual(jan6amUTC(15, 22));
});

it("extendWindowsByOvertime merges when the extension reaches the next window", () => {
  const windows = [
    win(jan6amUTC(15, 14), jan6amUTC(15, 22)),
    win(jan6amUTC(15, 23), jan6amUTC(16, 2)) // evening stint same local day
  ];
  // +4h on the LAST Jan-15 window (ends 20:00 local) reaches past midnight
  const result = extendWindowsByOvertime(
    windows,
    new Map([["2026-01-15", 4]]),
    TZ
  );
  expect(winTimes(result)).toEqual([
    [jan6amUTC(15, 14), jan6amUTC(15, 22)],
    [jan6amUTC(15, 23), jan6amUTC(16, 6)]
  ]);
});

it("extendWindowsByOvertime skips dates with no window", () => {
  const windows = [win(jan6amUTC(15, 14), jan6amUTC(15, 22))];
  const result = extendWindowsByOvertime(
    windows,
    new Map([["2026-01-16", 2]]),
    TZ
  );
  expect(winTimes(result)).toEqual(winTimes(windows));
});

it("buildPeopleBudgets keeps day rows in input order", () => {
  const map = buildPeopleBudgets([
    // prettier-ignore
    {
      workCenterId: "wc1",
      employeeId: "e1",
      date: "2026-01-15",
      shiftId: null,
      hours: 3
    },
    // prettier-ignore
    {
      workCenterId: "wc2",
      employeeId: "e1",
      date: "2026-01-15",
      shiftId: null,
      hours: 5
    },
    { workCenterId: "wc1", employeeId: "e1", date: "2026-01-16", shiftId: null }
  ]);
  expect(map.get("e1")?.get("2026-01-15")).toEqual([
    { workCenterId: "wc1", hours: 3 },
    { workCenterId: "wc2", hours: 5 }
  ]);
  expect(map.get("e1")?.get("2026-01-16")).toEqual([
    { workCenterId: "wc1", hours: null }
  ]);
});

it("buildPeopleBudgets merges a station's rows on one day", () => {
  const row = (
    workCenterId: string,
    shiftId: string,
    hours: number | null
  ) => ({
    workCenterId,
    employeeId: "e1",
    date: "2026-01-15",
    shiftId,
    hours
  });
  const timed = buildPeopleBudgets([row("wc1", "s1", 3), row("wc1", "s2", 2)]);
  expect(timed.get("e1")?.get("2026-01-15")).toEqual([
    { workCenterId: "wc1", hours: 5 }
  ]);

  const whole = buildPeopleBudgets([
    row("wc1", "s1", null),
    row("wc1", "s2", null)
  ]);
  expect(whole.get("e1")?.get("2026-01-15")).toEqual([
    { workCenterId: "wc1", hours: null }
  ]);
  // 8h day: the station keeps all of it, none is left unassigned
  const windows = [win(jan6amUTC(15, 14), jan6amUTC(15, 22))];
  const budgets = whole.get("e1") ?? new Map();
  expect(
    winTimes(
      clipWindowsToStation(windows, "wc1", new Set(["2026-01-15"]), budgets, TZ)
    )
  ).toEqual([[jan6amUTC(15, 14), jan6amUTC(15, 22)]]);
});

it("clipWindowsToStation with a sole whole-shift row keeps the full day", () => {
  const windows = [
    win(jan6amUTC(15, 14), jan6amUTC(15, 22)),
    win(jan6amUTC(16, 14), jan6amUTC(16, 22))
  ];
  const budgets = new Map([
    ["2026-01-15", [{ workCenterId: "wc1", hours: null }]]
  ]);
  const result = clipWindowsToStation(
    windows,
    "wc1",
    new Set(["2026-01-15"]),
    budgets,
    TZ
  );
  expect(winTimes(result)).toEqual([[jan6amUTC(15, 14), jan6amUTC(15, 22)]]);
});

it("clipWindowsToStation deals a split day out sequentially", () => {
  // 8h day: 8am-4pm local (14:00Z-22:00Z)
  const windows = [win(jan6amUTC(15, 14), jan6amUTC(15, 22))];
  const budgets = new Map([
    [
      "2026-01-15",
      [
        { workCenterId: "wc1", hours: 3 },
        { workCenterId: "wc2", hours: 5 }
      ]
    ]
  ]);
  const dates = new Set(["2026-01-15"]);
  // first row: the first 3 attended hours
  expect(
    winTimes(clipWindowsToStation(windows, "wc1", dates, budgets, TZ))
  ).toEqual([[jan6amUTC(15, 14), jan6amUTC(15, 17)]]);
  // second row: the following 5
  expect(
    winTimes(clipWindowsToStation(windows, "wc2", dates, budgets, TZ))
  ).toEqual([[jan6amUTC(15, 17), jan6amUTC(15, 22)]]);
});

it("clipWindowsToStation walks attended time across gaps (split shift)", () => {
  // 8-12 and 13-17 local => 14:00Z-18:00Z and 19:00Z-23:00Z
  const windows = [
    win(jan6amUTC(15, 14), jan6amUTC(15, 18)),
    win(jan6amUTC(15, 19), jan6amUTC(15, 23))
  ];
  const budgets = new Map([
    [
      "2026-01-15",
      [
        { workCenterId: "wc1", hours: 4 },
        { workCenterId: "wc2", hours: 4 }
      ]
    ]
  ]);
  const dates = new Set(["2026-01-15"]);
  expect(
    winTimes(clipWindowsToStation(windows, "wc1", dates, budgets, TZ))
  ).toEqual([[jan6amUTC(15, 14), jan6amUTC(15, 18)]]);
  expect(
    winTimes(clipWindowsToStation(windows, "wc2", dates, budgets, TZ))
  ).toEqual([[jan6amUTC(15, 19), jan6amUTC(15, 23)]]);
});

it("clipWindowsToStation deals a station's hours before a whole-shift row that sorts first", () => {
  // 8h day: 8am-4pm local (14:00Z-22:00Z)
  const windows = [win(jan6amUTC(15, 14), jan6amUTC(15, 22))];
  const budgets = new Map([
    [
      "2026-01-15",
      [
        { workCenterId: "wc1", hours: null },
        { workCenterId: "wc2", hours: 4 }
      ]
    ]
  ]);
  const dates = new Set(["2026-01-15"]);
  expect(
    winTimes(clipWindowsToStation(windows, "wc2", dates, budgets, TZ))
  ).toEqual([[jan6amUTC(15, 14), jan6amUTC(15, 18)]]);
  expect(
    winTimes(clipWindowsToStation(windows, "wc1", dates, budgets, TZ))
  ).toEqual([[jan6amUTC(15, 18), jan6amUTC(15, 22)]]);
});

it("clipWindowsToStation shares the rest of the day between whole-shift rows", () => {
  // 8h day; wc3 has 2h, wc1 and wc2 are whole-shift and get 3h each
  const windows = [win(jan6amUTC(15, 14), jan6amUTC(15, 22))];
  const budgets = new Map([
    [
      "2026-01-15",
      [
        { workCenterId: "wc1", hours: null },
        { workCenterId: "wc2", hours: null },
        { workCenterId: "wc3", hours: 2 }
      ]
    ]
  ]);
  const dates = new Set(["2026-01-15"]);
  expect(
    winTimes(clipWindowsToStation(windows, "wc3", dates, budgets, TZ))
  ).toEqual([[jan6amUTC(15, 14), jan6amUTC(15, 16)]]);
  expect(
    winTimes(clipWindowsToStation(windows, "wc1", dates, budgets, TZ))
  ).toEqual([[jan6amUTC(15, 16), jan6amUTC(15, 19)]]);
  expect(
    winTimes(clipWindowsToStation(windows, "wc2", dates, budgets, TZ))
  ).toEqual([[jan6amUTC(15, 19), jan6amUTC(15, 22)]]);
});

it("clipWindowsToStation without budget rows keeps the whole day", () => {
  const windows = [
    win(jan6amUTC(15, 14), jan6amUTC(15, 22)),
    win(jan6amUTC(16, 14), jan6amUTC(16, 22))
  ];
  const result = clipWindowsToStation(
    windows,
    "wc1",
    new Set(["2026-01-16"]),
    undefined,
    TZ
  );
  expect(winTimes(result)).toEqual([[jan6amUTC(16, 14), jan6amUTC(16, 22)]]);
});

it("subtractDates with an empty set returns the input untouched", () => {
  const windows = [win(jan6amUTC(15, 14), jan6amUTC(15, 22))];
  const result = subtractDates(windows, new Set(), TZ);
  expect(result).toBe(windows); // same reference — byte-identical guarantee
});

it("buildAssignmentsByEmployee inverts the board to employee -> date -> stations", () => {
  // wc1 has A+B on the 15th; wc2 has A on the 15th and 16th
  const peopleByWorkCenter = buildPeopleByWorkCenter([
    { workCenterId: "wc1", employeeId: "A", date: "2026-01-15", shiftId: null },
    { workCenterId: "wc1", employeeId: "B", date: "2026-01-15", shiftId: null },
    { workCenterId: "wc2", employeeId: "A", date: "2026-01-15", shiftId: null },
    { workCenterId: "wc2", employeeId: "A", date: "2026-01-16", shiftId: null }
  ]);
  const assignments = buildAssignmentsByEmployee(peopleByWorkCenter);
  expect([...(assignments.get("A")?.get("2026-01-15") ?? [])].sort()).toEqual([
    "wc1",
    "wc2"
  ]);
  expect([...(assignments.get("A")?.get("2026-01-16") ?? [])]).toEqual(["wc2"]);
  expect([...(assignments.get("B")?.get("2026-01-15") ?? [])]).toEqual(["wc1"]);
});

it("buildAssignmentsByEmployee marks who is on the board (spoken for)", () => {
  // A person on the board at all is "managed"; one who isn't stays a floater.
  const peopleByWorkCenter = buildPeopleByWorkCenter([
    {
      workCenterId: "wc-dmu",
      employeeId: "brad",
      date: "2026-01-15",
      shiftId: null
    }
  ]);
  const assignments = buildAssignmentsByEmployee(peopleByWorkCenter);
  expect(assignments.has("brad")).toBe(true); // manned somewhere => not a floater
  expect(assignments.has("carol")).toBe(false); // never on the board => floater
});

it("a company holiday is a day off for every person, on top of their own absences", () => {
  const result = withHolidays(
    new Map([["ann", new Set(["2026-10-30"])]]),
    ["ann", "bob"],
    new Set(["2026-10-26"])
  );

  expect(
    [...result.entries()].map(([id, dates]) => [id, [...dates].sort()])
  ).toEqual([
    ["ann", ["2026-10-26", "2026-10-30"]],
    ["bob", ["2026-10-26"]]
  ]);
});

describe("a night shift belongs to the day it starts, as the roster dates it", () => {
  // Thursday 22:00 to Friday 06:00 local
  const night = [win(jan6amUTC(16, 4), jan6amUTC(16, 12))];
  const thursday = "2026-01-15";
  const friday = "2026-01-16";

  it("works the whole shift at the station assigned that day", () => {
    const at = (date: string) =>
      clipWindowsToStation(night, "wc1", new Set([date]), undefined, TZ);
    expect(at(thursday)).toEqual(night);
    expect(at(friday)).toEqual([]);
  });

  it("takes that day's overtime at its end", () => {
    const withOvertime = (date: string) =>
      winTimes(extendWindowsByOvertime(night, new Map([[date, 2]]), TZ));
    expect(withOvertime(thursday)).toEqual([
      [jan6amUTC(16, 4), jan6amUTC(16, 14)]
    ]);
    expect(withOvertime(friday)).toEqual(winTimes(night));
  });

  it("is missed whole by someone absent that day", () => {
    expect(subtractAbsences(night, new Set([thursday]), TZ)).toEqual([]);
    expect(subtractAbsences(night, new Set([friday]), TZ)).toEqual(night);
  });
});

describe("a night shift and the next day's shift stay on their own days", () => {
  const thursday = "2026-01-15";
  const friday = "2026-01-16";
  // Thursday 22:00 to Friday 06:00 local, then Friday's own shift
  const shifts = (fridayStart: string, fridayEnd: string) =>
    expandEmployeeShifts(
      [
        { dayOfWeek: 4, startTime: "22:00", endTime: "06:00" },
        { dayOfWeek: 5, startTime: fridayStart, endTime: fridayEnd }
      ].map((shift) => ({ ...shift, employeeId: "ann", timezone: TZ })),
      jan6amUTC(12, 6),
      jan6amUTC(19, 6)
    ).get("ann")!;
  const atStation = (windows: CalendarWindow[], date: string) =>
    winTimes(
      clipWindowsToStation(windows, "wc", new Set([date]), undefined, TZ)
    );

  it("when one starts as the other ends", () => {
    const windows = shifts("06:00", "14:00");
    expect(atStation(windows, thursday)).toEqual([
      [jan6amUTC(16, 4), jan6amUTC(16, 12)]
    ]);
    expect(atStation(windows, friday)).toEqual([
      [jan6amUTC(16, 12), jan6amUTC(16, 20)]
    ]);
    expect(winTimes(subtractAbsences(windows, new Set([friday]), TZ))).toEqual([
      [jan6amUTC(16, 4), jan6amUTC(16, 12)]
    ]);
  });

  it("when one starts as the other ends and the person is off another day", () => {
    // Taking out a day still re-joins what is left; it must not join the two
    // shifts, or Thursday's station would get Friday's hours.
    const windows = shifts("06:00", "14:00");
    const wednesday = "2026-01-14";
    expect(
      winTimes(subtractAbsences(windows, new Set([wednesday]), TZ))
    ).toEqual(winTimes(windows));
    expect(winTimes(subtractDates(windows, new Set([wednesday]), TZ))).toEqual(
      winTimes(windows)
    );
  });

  it("when the night shift's overtime runs up to the next shift", () => {
    const windows = extendWindowsByOvertime(
      shifts("08:00", "16:00"),
      new Map([[thursday, 2]]),
      TZ
    );
    expect(atStation(windows, thursday)).toEqual([
      [jan6amUTC(16, 4), jan6amUTC(16, 14)]
    ]);
    expect(atStation(windows, friday)).toEqual([
      [jan6amUTC(16, 14), jan6amUTC(16, 22)]
    ]);
  });

  it("when the schedule runs during the night shift", () => {
    // Friday 03:00 local: five hours into Thursday's night shift
    const windows = expandEmployeeShifts(
      [{ dayOfWeek: 4, startTime: "22:00", endTime: "06:00" }].map((shift) => ({
        ...shift,
        employeeId: "ann",
        timezone: TZ
      })),
      jan6amUTC(16, 9),
      jan6amUTC(19, 6)
    ).get("ann")!;
    expect(atStation(windows, thursday)).toEqual([
      [jan6amUTC(16, 4), jan6amUTC(16, 12)]
    ]);
    expect(atStation(windows, friday)).toEqual([]);
  });

  it("when the overtime runs into the next shift, its hours are counted once", () => {
    const windows = extendWindowsByOvertime(
      shifts("07:00", "15:00"),
      new Map([[thursday, 2]]),
      TZ
    );
    expect(atStation(windows, thursday)).toEqual([
      [jan6amUTC(16, 4), jan6amUTC(16, 13)]
    ]);
    expect(atStation(windows, friday)).toEqual([
      [jan6amUTC(16, 13), jan6amUTC(16, 21)]
    ]);
  });
});

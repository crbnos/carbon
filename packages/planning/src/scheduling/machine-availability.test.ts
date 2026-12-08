// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  fromAbsolute,
  getDayOfWeek,
  parseAbsolute,
  toCalendarDate
} from "@internationalized/date";
import { assert, expect, it } from "vitest";
import { intersectWindows, subtractIntervals } from "./calendar-utils.ts";
import {
  closeHolidays,
  downtimeOutages,
  type LadderShiftRow,
  resolveLocationWindows,
  resolveWorkCenterWindows,
  type WorkCenterAvailabilityInput
} from "./machine-availability.ts";

const utc = (iso: string) => parseAbsolute(iso, "UTC").toDate().getTime();

// 2026-01-05 is a Monday; the range covers one full week.
const RANGE_START = utc("2026-01-05T00:00:00Z");
const RANGE_END = utc("2026-01-12T00:00:00Z");

const wc = (
  id: string,
  overrides: Partial<WorkCenterAvailabilityInput> = {}
): WorkCenterAvailabilityInput => ({
  id,
  alwaysOn: false,
  locationId: "loc1",
  timezone: "UTC",
  ...overrides
});

// Mon–Fri "HH:MM"–"HH:MM" ladder rows for a given work center / location.
const weekdayRows = <T extends Record<string, string>>(
  extra: T,
  startTime: string,
  endTime: string
): (LadderShiftRow & T)[] =>
  [1, 2, 3, 4, 5].map((dayOfWeek) => ({
    ...extra,
    dayOfWeek,
    startTime,
    endTime,
    timezone: "UTC"
  }));

it("ladder rung 1: two work-center shifts union into one 06:00–22:00 window/day", () => {
  const map = resolveWorkCenterWindows({
    workCenters: [wc("w1")],
    workCenterShiftRows: [
      ...weekdayRows({ workCenterId: "w1" }, "06:00", "14:00"),
      ...weekdayRows({ workCenterId: "w1" }, "14:00", "22:00")
    ],
    locationShiftRows: [],
    rangeStart: RANGE_START,
    rangeEnd: RANGE_END
  });
  const windows = map.get("w1")!;
  expect(windows.length).toBe(5); // Mon–Fri, weekend excluded
  expect(windows[0]?.start).toEqual(utc("2026-01-05T06:00:00.000Z"));
  expect(windows[0]?.end).toEqual(utc("2026-01-05T22:00:00.000Z"));
});

it("ladder rung 2: no WC shifts falls through to the location's shifts", () => {
  const map = resolveWorkCenterWindows({
    workCenters: [wc("w1")],
    workCenterShiftRows: [],
    locationShiftRows: weekdayRows({ locationId: "loc1" }, "09:00", "17:00"),
    rangeStart: RANGE_START,
    rangeEnd: RANGE_END
  });
  const windows = map.get("w1")!;
  expect(windows.length).toBe(5);
  expect(windows[0]?.start).toEqual(utc("2026-01-05T09:00:00.000Z"));
  expect(windows[0]?.end).toEqual(utc("2026-01-05T17:00:00.000Z"));
});

it("ladder rung 3: no shifts anywhere → stock Mon–Fri 08:00–16:00, none on the weekend", () => {
  const map = resolveWorkCenterWindows({
    workCenters: [wc("w1")],
    workCenterShiftRows: [],
    locationShiftRows: [],
    rangeStart: RANGE_START,
    rangeEnd: RANGE_END
  });
  const windows = map.get("w1")!;
  expect(windows.length).toBe(5); // Mon–Fri only
  expect(windows[0]?.start).toEqual(utc("2026-01-05T08:00:00.000Z"));
  expect(windows[0]?.end).toEqual(utc("2026-01-05T16:00:00.000Z"));
  // Saturday 2026-01-10 / Sunday 2026-01-11 produce no windows
  for (const w of windows) {
    const day = getDayOfWeek(
      toCalendarDate(fromAbsolute(w.start, "UTC")),
      "en-US"
    );
    assert(day >= 1 && day <= 5, `unexpected weekend window on day ${day}`);
  }
});

it("ladder rung 3 honors the location timezone", () => {
  const map = resolveWorkCenterWindows({
    workCenters: [wc("w1", { timezone: "America/New_York" })],
    workCenterShiftRows: [],
    locationShiftRows: [],
    rangeStart: RANGE_START,
    rangeEnd: RANGE_END
  });
  const windows = map.get("w1")!;
  // 08:00 America/New_York on 2026-01-05 = 13:00 UTC (EST, UTC-5);
  // 16:00 local = 21:00 UTC.
  expect(windows[0]?.start).toEqual(utc("2026-01-05T13:00:00.000Z"));
  expect(windows[0]?.end).toEqual(utc("2026-01-05T21:00:00.000Z"));
});

it("ladder: alwaysOn machine is one continuous window across the range", () => {
  const map = resolveWorkCenterWindows({
    workCenters: [wc("w1", { alwaysOn: true })],
    workCenterShiftRows: weekdayRows({ workCenterId: "w1" }, "06:00", "14:00"),
    locationShiftRows: weekdayRows({ locationId: "loc1" }, "09:00", "17:00"),
    rangeStart: RANGE_START,
    rangeEnd: RANGE_END
  });
  const windows = map.get("w1")!;
  expect(windows.length).toBe(1);
  expect(windows[0]?.start).toEqual(RANGE_START);
  expect(windows[0]?.end).toEqual(RANGE_END);
});

it("ladder: WC shifts win over location shifts (rung 1 before rung 2)", () => {
  const map = resolveWorkCenterWindows({
    workCenters: [wc("w1")],
    workCenterShiftRows: weekdayRows({ workCenterId: "w1" }, "06:00", "14:00"),
    locationShiftRows: weekdayRows({ locationId: "loc1" }, "09:00", "17:00"),
    rangeStart: RANGE_START,
    rangeEnd: RANGE_END
  });
  const windows = map.get("w1")!;
  expect(windows[0]?.start).toEqual(utc("2026-01-05T06:00:00.000Z"));
  expect(windows[0]?.end).toEqual(utc("2026-01-05T14:00:00.000Z"));
});

it("resolveLocationWindows: shifts if present, else the stock week", () => {
  const withShifts = resolveLocationWindows({
    timezone: "UTC",
    locationShiftRows: weekdayRows({}, "07:00", "15:00"),
    rangeStart: RANGE_START,
    rangeEnd: RANGE_END
  });
  expect(withShifts.length).toBe(5);
  expect(withShifts[0]?.start).toEqual(utc("2026-01-05T07:00:00.000Z"));

  const stock = resolveLocationWindows({
    timezone: "UTC",
    locationShiftRows: [],
    rangeStart: RANGE_START,
    rangeEnd: RANGE_END
  });
  expect(stock.length).toBe(5);
  expect(stock[0]?.start).toEqual(utc("2026-01-05T08:00:00.000Z"));
  expect(stock[0]?.end).toEqual(utc("2026-01-05T16:00:00.000Z"));
});

it("intersectWindows: overlap keeps the shared span", () => {
  const out = intersectWindows(
    [{ start: utc("2026-01-05T08:00:00Z"), end: utc("2026-01-05T16:00:00Z") }],
    [{ start: utc("2026-01-05T12:00:00Z"), end: utc("2026-01-05T20:00:00Z") }]
  );
  expect(out.length).toBe(1);
  expect(out[0]?.start).toEqual(utc("2026-01-05T12:00:00.000Z"));
  expect(out[0]?.end).toEqual(utc("2026-01-05T16:00:00.000Z"));
});

it("intersectWindows: containment keeps the inner window", () => {
  const out = intersectWindows(
    [{ start: utc("2026-01-05T00:00:00Z"), end: utc("2026-01-06T00:00:00Z") }],
    [{ start: utc("2026-01-05T09:00:00Z"), end: utc("2026-01-05T17:00:00Z") }]
  );
  expect(out.length).toBe(1);
  expect(out[0]?.start).toEqual(utc("2026-01-05T09:00:00.000Z"));
  expect(out[0]?.end).toEqual(utc("2026-01-05T17:00:00.000Z"));
});

it("intersectWindows: disjoint windows produce nothing", () => {
  const out = intersectWindows(
    [{ start: utc("2026-01-05T08:00:00Z"), end: utc("2026-01-05T10:00:00Z") }],
    [{ start: utc("2026-01-05T12:00:00Z"), end: utc("2026-01-05T14:00:00Z") }]
  );
  expect(out.length).toBe(0);
});

// --- machine downtime (subtractIntervals) -----------------------------------

it("downtime: an outage with a planned end splits a day's window in two", () => {
  const day = [
    { start: utc("2026-01-05T08:00:00Z"), end: utc("2026-01-05T16:00:00Z") }
  ];
  // Dispatch offline 10:00–12:00
  const out = subtractIntervals(day, [
    { start: utc("2026-01-05T10:00:00Z"), end: utc("2026-01-05T12:00:00Z") }
  ]);
  expect(out.length).toBe(2);
  expect(out[0]?.start).toEqual(utc("2026-01-05T08:00:00.000Z"));
  expect(out[0]?.end).toEqual(utc("2026-01-05T10:00:00.000Z"));
  expect(out[1]?.start).toEqual(utc("2026-01-05T12:00:00.000Z"));
  expect(out[1]?.end).toEqual(utc("2026-01-05T16:00:00.000Z"));
});

it("downtime: an open-ended outage empties the week's windows to the horizon", () => {
  const week = [
    { start: utc("2026-01-05T08:00:00Z"), end: utc("2026-01-05T16:00:00Z") },
    { start: utc("2026-01-06T08:00:00Z"), end: utc("2026-01-06T16:00:00Z") }
  ];
  // No end estimate → outage runs to the horizon (2026-02-05)
  const out = subtractIntervals(week, [
    { start: utc("2026-01-05T00:00:00Z"), end: utc("2026-02-05T00:00:00Z") }
  ]);
  expect(out.length).toBe(0);
});

it("downtime: no outages (e.g. a Completed dispatch) leaves the windows unchanged", () => {
  const week = [
    { start: utc("2026-01-05T08:00:00Z"), end: utc("2026-01-05T16:00:00Z") }
  ];
  const out = subtractIntervals(week, []);
  expect(out.length).toBe(1);
  expect(out[0]?.start).toEqual(utc("2026-01-05T08:00:00.000Z"));
  expect(out[0]?.end).toEqual(utc("2026-01-05T16:00:00.000Z"));
});

it("downtime: multiple outages in one window split it into the gaps", () => {
  const day = [
    { start: utc("2026-01-05T08:00:00Z"), end: utc("2026-01-05T18:00:00Z") }
  ];
  const out = subtractIntervals(day, [
    { start: utc("2026-01-05T09:00:00Z"), end: utc("2026-01-05T10:00:00Z") },
    { start: utc("2026-01-05T14:00:00Z"), end: utc("2026-01-05T15:00:00Z") }
  ]);
  expect(out.length).toBe(3);
  expect(out[0]?.end).toEqual(utc("2026-01-05T09:00:00.000Z"));
  expect(out[1]?.start).toEqual(utc("2026-01-05T10:00:00.000Z"));
  expect(out[1]?.end).toEqual(utc("2026-01-05T14:00:00.000Z"));
  expect(out[2]?.start).toEqual(utc("2026-01-05T15:00:00.000Z"));
});

it("intersectWindows: multi-window sweep intersects each overlap once", () => {
  const machine = [
    { start: utc("2026-01-05T08:00:00Z"), end: utc("2026-01-05T16:00:00Z") },
    { start: utc("2026-01-06T08:00:00Z"), end: utc("2026-01-06T16:00:00Z") }
  ];
  const person = [
    { start: utc("2026-01-05T12:00:00Z"), end: utc("2026-01-06T12:00:00Z") }
  ];
  const out = intersectWindows(machine, person);
  expect(out.length).toBe(2);
  expect(out[0]?.start).toEqual(utc("2026-01-05T12:00:00.000Z"));
  expect(out[0]?.end).toEqual(utc("2026-01-05T16:00:00.000Z"));
  expect(out[1]?.start).toEqual(utc("2026-01-06T08:00:00.000Z"));
  expect(out[1]?.end).toEqual(utc("2026-01-06T12:00:00.000Z"));
});

it("a holiday closes a shift-based work center for the whole local day; a lights-out one keeps running", () => {
  // Mon 26 Oct 2026 is a holiday. America/Chicago is UTC-5 that day.
  const dayShift = {
    start: utc("2026-10-26T11:00:00Z"),
    end: utc("2026-10-26T19:30:00Z")
  };
  const tuesday = {
    start: utc("2026-10-27T11:00:00Z"),
    end: utc("2026-10-27T19:30:00Z")
  };
  const around = {
    start: utc("2026-10-25T05:00:00Z"),
    end: utc("2026-10-28T05:00:00Z")
  };
  const result = closeHolidays({
    windowsByWorkCenter: new Map([
      ["wc-shift", [dayShift, tuesday]],
      ["wc-lights-out", [around]]
    ]),
    workCenters: [
      {
        id: "wc-shift",
        alwaysOn: false,
        locationId: "loc",
        timezone: "America/Chicago"
      },
      {
        id: "wc-lights-out",
        alwaysOn: true,
        locationId: "loc",
        timezone: "America/Chicago"
      }
    ],
    holidayDates: new Set(["2026-10-26"])
  });

  expect(result.get("wc-shift")).toEqual([tuesday]);
  expect(result.get("wc-lights-out")).toEqual([around]);
});

const dispatch = (
  overrides: Partial<Parameters<typeof downtimeOutages>[0]["dispatches"][0]>
) => ({
  id: "md-1",
  workCenterId: "wc-a",
  plannedStartTime: null,
  plannedEndTime: null,
  actualStartTime: null,
  actualEndTime: null,
  createdAt: "2026-01-05T06:00:00Z",
  status: "In Progress" as const,
  oeeImpact: "Down" as const,
  ...overrides
});

it("downtimeOutages: an actual time wins over the planned one, on the dispatch's station and every joined one", () => {
  const outages = downtimeOutages({
    dispatches: [
      dispatch({
        plannedStartTime: "2026-01-06T08:00:00Z",
        plannedEndTime: "2026-01-06T12:00:00Z",
        actualStartTime: "2026-01-06T09:00:00Z"
      })
    ],
    dispatchWorkCenters: [
      { maintenanceDispatchId: "md-1", workCenterId: "wc-b" },
      { maintenanceDispatchId: "md-1", workCenterId: "wc-elsewhere" }
    ],
    workCenterIds: ["wc-a", "wc-b"],
    now: utc("2026-01-06T10:00:00Z"),
    rangeEnd: RANGE_END
  });
  const window = {
    start: utc("2026-01-06T09:00:00Z"),
    end: utc("2026-01-06T12:00:00Z")
  };
  expect([...outages]).toEqual([
    ["wc-a", [window]],
    ["wc-b", [window]]
  ]);
});

it("downtimeOutages: a dispatch with no end is down to the range end, from its creation when it has no start", () => {
  const outages = downtimeOutages({
    dispatches: [dispatch({})],
    dispatchWorkCenters: [],
    workCenterIds: ["wc-a"],
    now: utc("2026-01-06T10:00:00Z"),
    rangeEnd: RANGE_END
  });
  expect(outages.get("wc-a")).toEqual([
    { start: utc("2026-01-05T06:00:00Z"), end: RANGE_END }
  ]);
});

const PLANNED_END = utc("2026-01-06T12:00:00Z");
it.each<[string, Parameters<typeof dispatch>[0], number, number]>([
  ["started, before its planned end", {}, PLANNED_END - 1, PLANNED_END],
  ["started, at its planned end", {}, PLANNED_END, RANGE_END],
  [
    "planned downtime, started",
    { oeeImpact: "Planned" },
    PLANNED_END,
    RANGE_END
  ],
  [
    "machine down, repair not started",
    { status: "Assigned", actualStartTime: null },
    PLANNED_END,
    RANGE_END
  ],
  [
    "planned downtime, never started",
    { status: "Open", oeeImpact: "Planned", actualStartTime: null },
    PLANNED_END,
    PLANNED_END
  ],
  [
    "with an actual end",
    { actualEndTime: "2026-01-06T11:00:00Z" },
    PLANNED_END,
    utc("2026-01-06T11:00:00Z")
  ]
])(
  "downtimeOutages: when an open dispatch ends: %s",
  (_, overrides, now, end) => {
    const outages = downtimeOutages({
      dispatches: [
        dispatch({
          plannedStartTime: "2026-01-06T09:00:00Z",
          plannedEndTime: "2026-01-06T12:00:00Z",
          actualStartTime: "2026-01-06T09:00:00Z",
          ...overrides
        })
      ],
      dispatchWorkCenters: [],
      workCenterIds: ["wc-a"],
      now,
      rangeEnd: RANGE_END
    });
    expect(outages.get("wc-a")).toEqual([
      { start: utc("2026-01-06T09:00:00Z"), end }
    ]);
  }
);

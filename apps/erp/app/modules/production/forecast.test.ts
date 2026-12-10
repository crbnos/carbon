// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  getForecastNonWorkingIntervals,
  getWorkCenterNonWorkingIntervals,
  groupQualifiedPeople
} from "./production.service";

const iso = (s: string) => Date.parse(s);

// A shift row with no weekday runs on, overridden per test.
const shift = (over: Partial<Record<string, unknown>> = {}) => ({
  startTime: "06:00:00",
  endTime: "14:00:00",
  monday: false,
  tuesday: false,
  wednesday: false,
  thursday: false,
  friday: false,
  saturday: false,
  sunday: false,
  ...over
});

describe("getForecastNonWorkingIntervals", () => {
  it("shades the whole window when it falls on a non-working day", () => {
    // Saturday 2026-08-22: the stock week is Mon–Fri only, so the entire day is
    // non-working — one interval spanning the window.
    const start = iso("2026-08-22T04:00:00Z");
    const end = iso("2026-08-23T04:00:00Z");
    const result = getForecastNonWorkingIntervals({
      timeZone: "America/New_York",
      shifts: [],
      windowStartMs: start,
      windowEndMs: end
    });

    expect(result).toEqual([{ start, end }]);
  });
});

describe("getWorkCenterNonWorkingIntervals", () => {
  // Monday 17 Aug 2026 in America/New_York (UTC-4).
  const monday = {
    timeZone: "America/New_York",
    holidayDates: new Set<string>(),
    rangeStart: iso("2026-08-17T04:00:00Z"),
    rangeEnd: iso("2026-08-18T04:00:00Z")
  };

  it("shades each station on its own hours, and a lights-out station not at all", () => {
    const result = getWorkCenterNonWorkingIntervals({
      ...monday,
      workCenters: [
        { id: "mill", alwaysOn: false },
        { id: "evening", alwaysOn: false },
        { id: "oven", alwaysOn: true }
      ],
      workCenterShifts: [{ workCenterId: "evening", shiftId: "swing" }],
      shifts: [
        { id: "day", ...shift({ monday: true }) },
        {
          id: "swing",
          ...shift({ startTime: "14:00:00", endTime: "22:00:00", monday: true })
        }
      ] as never
    });

    expect(result).toEqual(
      new Map([
        [
          "mill",
          [
            {
              start: iso("2026-08-17T04:00:00Z"),
              end: iso("2026-08-17T10:00:00Z")
            },
            {
              start: iso("2026-08-18T02:00:00Z"),
              end: iso("2026-08-18T04:00:00Z")
            }
          ]
        ],
        [
          "evening",
          [
            {
              start: iso("2026-08-17T04:00:00Z"),
              end: iso("2026-08-17T18:00:00Z")
            },
            {
              start: iso("2026-08-18T02:00:00Z"),
              end: iso("2026-08-18T04:00:00Z")
            }
          ]
        ],
        ["oven", []]
      ])
    );
  });
});

describe("groupQualifiedPeople", () => {
  const group = (
    overrides: Partial<Parameters<typeof groupQualifiedPeople>[0]> = {}
  ) =>
    groupQualifiedPeople({
      processByAbility: new Map([
        ["ab-weld", "weld"],
        ["ab-paint", "paint"]
      ]),
      qualifications: [
        { employeeId: "ana", abilityId: "ab-weld", expiresAt: null },
        { employeeId: "ben", abilityId: "ab-weld", expiresAt: "2026-10-27" }
      ],
      nameById: new Map([
        ["ana", "Ana"],
        ["ben", "Ben"]
      ]),
      assignments: [
        { employeeId: "ana", date: "2026-10-28", station: "Mill" },
        { employeeId: "ana", date: "2026-10-29", station: "Lathe" },
        { employeeId: "ana", date: "2026-10-30", station: "Saw" }
      ],
      absences: [{ employeeId: "ana", date: "2026-10-30" }],
      fromDate: "2026-10-27",
      ...overrides
    });

  // Ben's qualification expires today; Ana is away on the Saw day.
  it("lists who is qualified today and the stations they are committed to", () => {
    expect(group()).toEqual(
      new Map([
        ["weld", [{ name: "Ana", stations: ["Lathe", "Mill"] }]],
        ["paint", []]
      ])
    );
  });
});

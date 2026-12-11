// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { parseAbsolute } from "@internationalized/date";
import { assert, expect, it } from "vitest";
import { expandCalendar, intersectWindows } from "./calendar-utils.ts";
import {
  type AllocationResult,
  type AllocationSuccess,
  type AttendedAllocationSuccess,
  allocateAttendedOperation,
  allocateOperation,
  type EligibleMember,
  formatBlockingJobs,
  isConflict,
  type ReservationInterval,
  type ResourceCapacityData
} from "./slot-allocator.ts";

const utc = (iso: string) => parseAbsolute(iso, "UTC").toDate().getTime();

// 2026-01-05 is a Monday
const RANGE_START = utc("2026-01-05T00:00:00Z");
const HORIZON = utc("2026-01-19T00:00:00Z");

// Mon-Fri 08:00-16:00 UTC — a person's shift pattern
const weekdayShifts = [1, 2, 3, 4, 5].map((dayOfWeek) => ({
  dayOfWeek,
  startTime: "08:00",
  endTime: "16:00"
}));
const weekdayWindows = expandCalendar(weekdayShifts, RANGE_START, HORIZON);
const alwaysOpen = [{ start: RANGE_START, end: HORIZON }];

function makeCapacity(
  reservations: ReservationInterval[] = []
): ResourceCapacityData {
  return {
    workCenter: { id: "wc1" },
    windows: alwaysOpen,
    reservations
  };
}

function member(employeeId: string, windows = alwaysOpen): EligibleMember {
  return { employeeId, windows };
}

function expectSlot(r: AllocationResult): AllocationSuccess {
  assert(!isConflict(r), `expected slot, got conflict: ${JSON.stringify(r)}`);
  return r;
}

function expectAttended(
  r: AttendedAllocationSuccess | { conflict: string }
): AttendedAllocationSuccess {
  assert(!isConflict(r), `expected slot, got conflict: ${JSON.stringify(r)}`);
  return r;
}

// --- machine gating (ungated operations) ------------------------------------

it("work center capacity is 1 — ungated ops queue back to back", () => {
  const capacity = makeCapacity();
  const placed: AllocationSuccess[] = [];

  for (let i = 0; i < 3; i++) {
    const slot = expectSlot(
      allocateOperation({
        durationHours: 4,
        earliestStart: utc("2026-01-05T08:00:00Z"),
        horizonEnd: HORIZON,
        capacity
      })
    );
    placed.push(slot);
    capacity.reservations.push({ startAt: slot.start, endAt: slot.end });
  }

  // One operation at a time: each op starts when the previous one ends
  expect(placed[0]?.start).toEqual(utc("2026-01-05T08:00:00.000Z"));
  expect(placed[0]?.end).toEqual(utc("2026-01-05T12:00:00.000Z"));
  expect(placed[1]?.start).toEqual(utc("2026-01-05T12:00:00.000Z"));
  expect(placed[1]?.end).toEqual(utc("2026-01-05T16:00:00.000Z"));
  expect(placed[2]?.start).toEqual(utc("2026-01-05T16:00:00.000Z"));
  expect(placed[2]?.end).toEqual(utc("2026-01-05T20:00:00.000Z"));

  // The first op didn't wait; the queued ones attribute their wait to the
  // machine, held by untagged (same-job in-run) reservations
  expect(placed[0]?.wait).toBeNull();
  expect(placed[1]?.wait).toEqual({
    resource: "machine",
    blockers: null,
    ownJobAhead: true
  });
  expect(placed[2]?.wait?.resource).toBe("machine");
});

it("conflict when the machine is booked through the horizon (ungated)", () => {
  const capacity = makeCapacity([
    { startAt: RANGE_START, endAt: HORIZON, readableJobId: "J000009" }
  ]);

  const result = allocateOperation({
    durationHours: 2,
    earliestStart: utc("2026-01-05T08:00:00Z"),
    horizonEnd: HORIZON,
    capacity
  });

  expect(result).toEqual({
    conflict: "No work center capacity available before 2026-01-19"
  });
});

it("conflict when the horizon is exhausted", () => {
  const result = allocateOperation({
    durationHours: 24 * 30, // longer than the two-week horizon
    earliestStart: utc("2026-01-05T08:00:00Z"),
    horizonEnd: HORIZON,
    capacity: makeCapacity()
  });

  expect(isConflict(result)).toBe(true);
});

// --- machine hours bound placement (shift-bound work centers) ---------------

it("a 24×7 member clipped to an 8h machine window works only machine hours", () => {
  const capacity: ResourceCapacityData = {
    workCenter: { id: "wc1" },
    windows: weekdayWindows, // 8h/day
    reservations: []
  };
  // Person is available around the clock, but the selector clips them to the
  // machine's hours — a person can't run a closed machine.
  const clipped = intersectWindows(alwaysOpen, capacity.windows);
  const r = expectAttended(
    allocateAttendedOperation({
      attendedHours: 12,
      totalHours: 12,
      earliestStart: utc("2026-01-05T08:00:00Z"),
      horizonEnd: HORIZON,
      capacity,
      members: [member("emp-sam", clipped)],
      busyByEmployee: new Map()
    })
  );
  // 8h Monday + 4h Tuesday — never overnight, despite the person being 24×7
  expect(r.segments.length).toBe(2);
  expect(r.segments[0]?.startAt).toEqual(utc("2026-01-05T08:00:00.000Z"));
  expect(r.segments[0]?.endAt).toEqual(utc("2026-01-05T16:00:00.000Z"));
  expect(r.segments[1]?.startAt).toEqual(utc("2026-01-06T08:00:00.000Z"));
  expect(r.segments[1]?.endAt).toEqual(utc("2026-01-06T12:00:00.000Z"));
  expect(r.attendedEnd).toEqual(utc("2026-01-06T12:00:00.000Z"));
});

// --- attended windows, relay, lights-out (gated operations) -----------------

it("zero attended hours: no person booked, machine-only placement", () => {
  const r = expectAttended(
    allocateAttendedOperation({
      attendedHours: 0,
      totalHours: 2,
      earliestStart: utc("2026-01-05T08:00:00Z"),
      horizonEnd: HORIZON,
      capacity: makeCapacity(),
      members: [member("emp-sam", weekdayWindows)],
      busyByEmployee: new Map()
    })
  );

  expect(r.segments).toEqual([]);
  expect(r.start).toEqual(utc("2026-01-05T08:00:00.000Z"));
  expect(r.end).toEqual(utc("2026-01-05T10:00:00.000Z"));
  expect(r.wait).toBeNull();
});

it("machine-only work that comes up after closing starts when the machine opens", () => {
  const fridayClose = utc("2026-01-09T16:00:00Z");
  const mondayOpen = utc("2026-01-12T08:00:00Z");
  const place = (totalHours: number) =>
    allocateAttendedOperation({
      attendedHours: 0,
      totalHours,
      earliestStart: fridayClose,
      horizonEnd: HORIZON,
      capacity: { ...makeCapacity(), windows: weekdayWindows },
      members: [],
      busyByEmployee: new Map()
    });

  expect(place(2)).toEqual({
    start: mondayOpen,
    attendedEnd: mondayOpen,
    end: utc("2026-01-12T10:00:00Z"),
    segments: [],
    // it waited for the machine, not for a person
    wait: { resource: "machine", blockers: null, ownJobAhead: false }
  });
});

it("work with nothing left to run waits for no machine and no opening hour", () => {
  const earliestStart = utc("2026-01-09T18:00:00Z"); // after closing
  const capacity = {
    ...makeCapacity([{ startAt: RANGE_START, endAt: HORIZON - 1 }]),
    windows: weekdayWindows
  };
  const done = { start: earliestStart, end: earliestStart, wait: null };

  expect(
    allocateOperation({
      durationHours: 0,
      earliestStart,
      horizonEnd: HORIZON,
      capacity
    })
  ).toEqual(done);
  expect(
    allocateAttendedOperation({
      attendedHours: 0,
      totalHours: 0,
      earliestStart,
      horizonEnd: HORIZON,
      capacity,
      members: [],
      busyByEmployee: new Map()
    })
  ).toEqual({ ...done, attendedEnd: earliestStart, segments: [] });
});

it("no eligible people is an immediate conflict", () => {
  const result = allocateAttendedOperation({
    attendedHours: 1,
    totalHours: 1,
    earliestStart: utc("2026-01-05T08:00:00Z"),
    horizonEnd: HORIZON,
    capacity: makeCapacity(),
    members: [],
    busyByEmployee: new Map()
  });

  expect(result).toEqual({ conflict: "No qualified operator available" });
});

it("machine busy blocks the attended start — attribution machine", () => {
  const capacity = makeCapacity([
    {
      startAt: utc("2026-01-05T08:00:00Z"),
      endAt: utc("2026-01-05T10:00:00Z"),
      readableJobId: "J000009"
    }
  ]);

  const r = expectAttended(
    allocateAttendedOperation({
      attendedHours: 2,
      totalHours: 2,
      earliestStart: utc("2026-01-05T08:00:00Z"),
      horizonEnd: HORIZON,
      capacity,
      members: [member("emp-sam")],
      busyByEmployee: new Map()
    })
  );

  expect(r.start).toEqual(utc("2026-01-05T10:00:00.000Z"));
  expect(r.wait).toEqual({
    resource: "machine",
    blockers: "queued behind J000009 (1 op)",
    ownJobAhead: false
  });
});

it("interleaving: machine frees first, operator binds last — attribution follows the last blocker", () => {
  const capacity = makeCapacity([
    {
      startAt: utc("2026-01-05T08:00:00Z"),
      endAt: utc("2026-01-05T10:00:00Z"),
      readableJobId: "J000009"
    }
  ]);
  const busy = new Map<string, ReservationInterval[]>([
    [
      "emp-sam",
      [
        {
          startAt: utc("2026-01-05T09:00:00Z"),
          endAt: utc("2026-01-05T13:00:00Z"),
          readableJobId: "J000010"
        }
      ]
    ]
  ]);

  const r = expectAttended(
    allocateAttendedOperation({
      attendedHours: 2,
      totalHours: 2,
      earliestStart: utc("2026-01-05T08:00:00Z"),
      horizonEnd: HORIZON,
      capacity,
      members: [member("emp-sam")],
      busyByEmployee: busy
    })
  );

  expect(r.start).toEqual(utc("2026-01-05T13:00:00.000Z"));
  expect(r.wait).toEqual({
    resource: "operator",
    blockers: "queued behind J000010 (1 op)",
    ownJobAhead: false
  });
});

it("attended op conflicts when the machine is booked through the horizon", () => {
  const capacity = makeCapacity([
    { startAt: RANGE_START, endAt: HORIZON, readableJobId: "J000009" }
  ]);

  const result = allocateAttendedOperation({
    attendedHours: 1,
    totalHours: 2,
    earliestStart: utc("2026-01-05T08:00:00Z"),
    horizonEnd: HORIZON,
    capacity,
    members: [member("emp-sam")],
    busyByEmployee: new Map()
  });

  expect(result).toEqual({
    conflict:
      "No slot with both an open work center and a qualified operator available before 2026-01-19"
  });
});

it("least-loaded available person takes over when the incumbent is absent", () => {
  // Two people around the clock; Alex already carries 4h of bookings, Zoe 0.
  // A fresh op should go to Zoe (least loaded), not Alex, not id-order.
  const alex = member("emp-alex");
  const zoe = member("emp-zoe");
  const busy = new Map<string, ReservationInterval[]>([
    [
      "emp-alex",
      [
        {
          startAt: utc("2026-01-05T00:00:00Z"),
          endAt: utc("2026-01-05T04:00:00Z"),
          readableJobId: "J000001"
        }
      ]
    ]
  ]);

  const r = expectAttended(
    allocateAttendedOperation({
      attendedHours: 1,
      totalHours: 1,
      earliestStart: utc("2026-01-05T08:00:00Z"),
      horizonEnd: HORIZON,
      capacity: makeCapacity(),
      members: [alex, zoe],
      busyByEmployee: busy
    })
  );

  expect(r.segments.length).toBe(1);
  expect(r.segments[0]?.employeeId).toBe("emp-zoe");
});

// --- formatBlockingJobs -----------------------------------------------------

function interval(
  startIso: string,
  endIso: string,
  readableJobId?: string
): ReservationInterval {
  return { startAt: utc(startIso), endAt: utc(endIso), readableJobId };
}

it("formatBlockingJobs treats touching intervals as non-overlapping", () => {
  const reservations = [
    // ends exactly at region start / starts exactly at region end
    interval("2026-01-05T06:00:00Z", "2026-01-05T08:00:00Z", "J000003"),
    interval("2026-01-05T16:00:00Z", "2026-01-05T18:00:00Z", "J000004")
  ];

  expect(
    formatBlockingJobs(
      reservations,
      utc("2026-01-05T08:00:00Z"),
      utc("2026-01-05T16:00:00Z")
    )
  ).toBeNull();
});

it("formatBlockingJobs returns null for an empty region or no blockers", () => {
  const tagged = [
    interval("2026-01-05T08:00:00Z", "2026-01-05T12:00:00Z", "J000005")
  ];
  // zero-width region (op started exactly when it could have)
  expect(
    formatBlockingJobs(
      tagged,
      utc("2026-01-05T08:00:00Z"),
      utc("2026-01-05T08:00:00Z")
    )
  ).toBeNull();
  expect(
    formatBlockingJobs(
      [],
      utc("2026-01-05T08:00:00Z"),
      utc("2026-01-06T00:00:00Z")
    )
  ).toBeNull();
});

it("formatBlockingJobs ranks by op count then job id, capping at 3", () => {
  const reservations = [
    interval("2026-01-05T08:00:00Z", "2026-01-05T09:00:00Z", "J000004"),
    interval("2026-01-05T09:00:00Z", "2026-01-05T10:00:00Z", "J000002"),
    interval("2026-01-05T10:00:00Z", "2026-01-05T11:00:00Z", "J000002"),
    interval("2026-01-05T11:00:00Z", "2026-01-05T12:00:00Z", "J000003"),
    interval("2026-01-05T12:00:00Z", "2026-01-05T13:00:00Z", "J000001")
  ];

  expect(
    formatBlockingJobs(
      reservations,
      utc("2026-01-05T08:00:00Z"),
      utc("2026-01-05T16:00:00Z")
    )
  ).toBe(
    "queued behind J000002 (2 ops), J000001 (1 op), J000003 (1 op), +1 more"
  );
});

// --- people team mode (station people works the same op together) ---------------

it("team: single member matches the legacy attended result", () => {
  const argsBase = {
    attendedHours: 5,
    totalHours: 5,
    earliestStart: utc("2026-01-05T08:00:00Z"),
    horizonEnd: HORIZON,
    capacity: makeCapacity(),
    members: [member("bob", weekdayWindows)],
    busyByEmployee: new Map<string, ReservationInterval[]>()
  };
  const legacy = expectAttended(allocateAttendedOperation(argsBase));
  const team = expectAttended(
    allocateAttendedOperation({
      ...argsBase,
      team: { setupHours: 1, laborHours: 4, machineHours: 0 }
    })
  );
  expect(team.start).toEqual(legacy.start);
  expect(team.attendedEnd).toEqual(legacy.attendedEnd);
  expect(team.end).toEqual(legacy.end);
  expect(team.segments.length).toBe(1);
  expect(team.segments[0]?.employeeId).toBe("bob");
});

it("team: machine time is not compressed", () => {
  // Setup 1h, labor 4h, machine 6h. Two members: attended = 1h + 2h = 3h
  // (ends 11:00). Machine ran concurrently for the 2h labor wall-clock;
  // remaining 4h unattended -> end 15:00. (Legacy would end at
  // setup + max(labor, machine) = 7h -> 15:00 too, but attended would be 5h.)
  const r = expectAttended(
    allocateAttendedOperation({
      attendedHours: 5,
      totalHours: 7,
      earliestStart: utc("2026-01-05T08:00:00Z"),
      horizonEnd: HORIZON,
      capacity: makeCapacity(),
      members: [member("bob"), member("carol")],
      busyByEmployee: new Map(),
      team: { setupHours: 1, laborHours: 4, machineHours: 6 }
    })
  );
  expect(r.attendedEnd).toEqual(utc("2026-01-05T11:00:00.000Z"));
  expect(r.end).toEqual(utc("2026-01-05T15:00:00.000Z"));
});

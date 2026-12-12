// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Laws of the schedule that hold for any shop. The seed is fixed, so a run
// repeats; raise RUNS to search further.

import { fromAbsolute, toCalendarDate } from "@internationalized/date";
import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import {
  type CalendarWindow,
  expandCalendar,
  intersectWindows,
  STOCK_WEEK_SHIFTS
} from "./calendar-utils";
import { DAY_MS, HOUR_MS, localDayOf, MINUTE_MS } from "./date-utils";
import { DependencyGraphImpl } from "./dependency-manager";
import { calendarAdapters, computeNeedByDates } from "./need-by-calculator";
import { clipWindowsToStation } from "./people-utils";
import type { ReservationInterval } from "./slot-allocator";
import type { PlannedReservation, ScheduledOperation } from "./types";
import { WorkCenterSelector, workCenterPools } from "./work-center-selector";

const RUNS = 300;

// Each property runs hundreds of cases. A CI runner busy with every package's
// tests runs them about 30 times slower than a laptop, past the 5s default.
vi.setConfig({ testTimeout: 30_000 });
const TIME_ZONE = "America/New_York";
/** A Friday morning, so work runs over a weekend. */
const NOW = Date.UTC(2026, 0, 2, 13);
const HORIZON_END = NOW + 60 * DAY_MS;

const openHours = (from = NOW) =>
  expandCalendar(STOCK_WEEK_SHIFTS, from, HORIZON_END, TIME_ZONE);

const shop = fc.record({
  machines: fc.integer({ min: 1, max: 3 }),
  requiresStaffing: fc.boolean(),
  operations: fc.array(
    fc.record({
      needsQualifiedPerson: fc.boolean(),
      setup: fc.constantFrom(0, 0.5),
      labor: fc.constantFrom(0, 1, 5),
      machine: fc.constantFrom(0, 2, 12),
      after: fc.option(fc.nat(6), { nil: null }),
      running: fc.constantFrom(false, false, true)
    }),
    { minLength: 1, maxLength: 8 }
  ),
  people: fc.array(
    fc.record({ expiresAt: fc.constantFrom(null, "2026-01-12") }),
    { maxLength: 3 }
  ),
  // what other jobs already hold
  bookings: fc.array(
    fc.record({
      machine: fc.nat(2),
      startHour: fc.nat(100),
      hours: fc.integer({ min: 1, max: 9 })
    }),
    { maxLength: 4 }
  )
});
type Shop = typeof shop extends fc.Arbitrary<infer T> ? T : never;

const operationOf = (
  id: string,
  overrides: Partial<ScheduledOperation>
): ScheduledOperation => ({
  id,
  jobId: "job",
  processId: "open",
  workCenterId: null,
  order: 0,
  setupUnit: "Total Hours",
  laborUnit: "Total Hours",
  machineUnit: "Total Hours",
  operationQuantity: 10,
  quantityComplete: 0,
  startDate: null,
  dueDate: null,
  priority: 1,
  durationHours: 1,
  durationDays: 1,
  hasConflict: false,
  conflictReason: null,
  status: "Ready",
  ...overrides
});

function schedule(shape: Shop) {
  const machines = Array.from({ length: shape.machines }, (_, i) => `wc${i}`);
  const heldByOthers = new Map<string, ReservationInterval[]>(
    machines.map((id) => [id, []])
  );
  for (const { machine, startHour, hours } of shape.bookings) {
    const startAt = NOW + startHour * HOUR_MS;
    heldByOthers.get(machines[machine % machines.length]!)!.push({
      startAt,
      endAt: startAt + hours * HOUR_MS
    });
  }
  const people = shape.people.map(({ expiresAt }, i) => ({
    employeeId: `person${i}`,
    expiresAt,
    windows: openHours()
  }));
  const operations = shape.operations.map((op, i) =>
    operationOf(`op${i}`, {
      processId: op.needsQualifiedPerson ? "gated" : "open",
      workCenterId: op.running ? machines[i % machines.length]! : null,
      order: i,
      setupTime: op.setup,
      laborTime: op.labor,
      machineTime: op.machine,
      status: op.running ? "In Progress" : "Ready"
    })
  );
  const dependencies = shape.operations.flatMap((op, i) =>
    op.after !== null && op.after < i
      ? [{ operationId: `op${i}`, dependsOnId: `op${op.after}`, jobId: "job" }]
      : []
  );

  const selector = new WorkCenterSelector(
    workCenterPools(
      [
        { id: "gated", workCenters: machines },
        { id: "open", workCenters: machines }
      ],
      machines.map((id) => ({ id }))
    )
  );
  selector.setFiniteContext({
    capacityByWorkCenter: new Map(
      machines.map((id) => [
        id,
        {
          workCenter: { id },
          windows: openHours(),
          reservations: [...heldByOthers.get(id)!]
        }
      ])
    ),
    requirementByProcess: new Map([
      ["gated", { abilityId: "weld", abilityName: "Welding" }]
    ]),
    employeesByAbility: new Map([["weld", people]]),
    reservationsByEmployee: new Map(),
    dependencies,
    now: NOW,
    horizonDays: 60,
    windowsEnd: HORIZON_END,
    peopleByWorkCenter: new Map(),
    assignmentsByEmployee: new Map(),
    requiresStaffing: shape.requiresStaffing,
    peopleBudgets: new Map(),
    windowsByEmployee: new Map(people.map((p) => [p.employeeId, p.windows])),
    locationWindows: openHours(),
    clockedInByOperation: new Map(),
    timeZone: TIME_ZONE,
    operationsWithEvents: new Set()
  });
  const selections = selector.selectWorkCentersForOperations(operations);
  const booked = selector
    .getPlannedReservations()
    .filter((r) => !r.isPlaceholder && r.endAt > r.startAt);
  return {
    selections,
    operations,
    dependencies,
    people,
    heldByOthers,
    machineTime: booked.filter((r) => r.resourceKind === "WorkCenter"),
    peopleTime: booked.filter((r) => r.resourceKind === "Employee")
  };
}

type Span = Pick<PlannedReservation, "startAt" | "endAt">;
const overlap = (a: Span, b: Span) =>
  a.startAt < b.endAt && b.startAt < a.endAt;
const clashes = (rows: PlannedReservation[]) =>
  rows.filter((a, i) =>
    rows.some((b, j) => i < j && a.resourceId === b.resourceId && overlap(a, b))
  );
const covers = (windows: CalendarWindow[], { startAt, endAt }: Span) =>
  windows.some((w) => w.start <= startAt && endAt <= w.end);

const holds = (law: (plan: ReturnType<typeof schedule>) => void) =>
  fc.assert(
    fc.property(shop, (shape) => {
      law(schedule(shape));
    }),
    { seed: 1, numRuns: RUNS }
  );

describe("for any shop, the schedule", () => {
  it("runs one operation at a time on a machine", () => {
    holds(({ machineTime, heldByOthers }) => {
      expect(clashes(machineTime)).toEqual([]);
      const onHeldTime = machineTime.filter((r) =>
        heldByOthers.get(r.resourceId)!.some((held) => overlap(r, held))
      );
      expect(onHeldTime).toEqual([]);
    });
  });

  it("starts work only while its machine is open", () => {
    const open = openHours();
    holds(({ machineTime }) => {
      const closed = machineTime.filter(
        (r) => !open.some((w) => w.start <= r.startAt && r.startAt < w.end)
      );
      expect(closed).toEqual([]);
    });
  });

  it("puts nobody in two places at once", () => {
    holds(({ peopleTime }) => expect(clashes(peopleTime)).toEqual([]));
  });

  it("books people only on shift, while the machine is open", () => {
    const openTime = openHours();
    holds(({ peopleTime }) =>
      expect(peopleTime.filter((r) => !covers(openTime, r))).toEqual([])
    );
  });

  it("books nobody from the day their qualification expires", () => {
    holds(({ peopleTime, people }) => {
      const expiry = new Map(people.map((p) => [p.employeeId, p.expiresAt]));
      const expired = peopleTime.filter((r) => {
        const expiresAt = expiry.get(r.resourceId);
        return (
          expiresAt && localDayOf(r.endAt - 1, TIME_ZONE).dateKey >= expiresAt
        );
      });
      expect(expired).toEqual([]);
    });
  });

  it("starts no operation before the one it waits for ends", () => {
    holds(({ selections, operations, dependencies }) => {
      const running = new Set(
        operations
          .filter((op) => op.status === "In Progress")
          .map((op) => op.id)
      );
      for (const { operationId, dependsOnId } of dependencies) {
        if (running.has(operationId)) continue;
        const start = selections.get(operationId)?.placedStart;
        const before = selections.get(dependsOnId);
        const end = before?.placedEnd ?? before?.placeholderEnd;
        if (start && end) expect(start >= end).toBe(true);
      }
    });
  });

  it("gives every operation a slot or a reason it has none", () => {
    holds(({ selections, operations }) => {
      const silent = operations.filter((op) => {
        const selection = selections.get(op.id);
        return !selection?.placedEnd && !selection?.conflict;
      });
      expect(silent).toEqual([]);
    });
  });
});

describe("for any calendar", () => {
  it("the local day of an instant is the one the time zone gives", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...Intl.supportedValuesOf("timeZone")),
        fc.integer({ min: Date.UTC(1995, 0), max: Date.UTC(2045, 0) }),
        (timeZone, instant) => {
          // the later calls answer from what the first resolved
          for (const ms of [instant, instant + MINUTE_MS, instant + HOUR_MS]) {
            expect(localDayOf(ms, timeZone).dateKey).toBe(
              toCalendarDate(fromAbsolute(ms, timeZone)).toString()
            );
          }
        }
      ),
      {
        seed: 1,
        numRuns: 2000,
        // clocks went back across midnight: Sunday, then Saturday again
        examples: [["America/St_Johns", Date.UTC(2010, 10, 7, 2, 30, 30)]]
      }
    );
  });

  it("the need-by dates do not depend on the hour the schedule runs", () => {
    const needBy = (now: number, hours: number[]) => {
      const operations = hours.map((durationHours, i) =>
        operationOf(`op${i}`, { order: i, durationHours })
      );
      return computeNeedByDates({
        operations,
        graph: new DependencyGraphImpl(
          operations.map((op) => ({
            id: op.id,
            jobId: op.jobId,
            processId: op.processId
          })),
          operations.slice(1).map((op, i) => ({
            operationId: op.id,
            dependsOnId: `op${i}`,
            jobId: "job"
          }))
        ),
        jobDueDate: "2026-02-20",
        ...calendarAdapters(
          {
            workCenterCalendars: new Map(),
            locationDefaultWindows: openHours(now)
          },
          TIME_ZONE
        )
      });
    };
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 7 * 24 * 60 }),
        fc.array(fc.constantFrom(1, 8, 12, 24), { minLength: 1, maxLength: 5 }),
        (minutes, hours) => {
          expect(needBy(NOW + minutes * MINUTE_MS, hours)).toEqual(
            needBy(NOW, hours)
          );
        }
      ),
      { seed: 1, numRuns: 100 }
    );
  });

  it("a split day gives each station its own hours and leaves none over", () => {
    const monday = "2026-01-05";
    const day = openHours().filter(
      (w) => localDayOf(w.start, TIME_ZONE).dateKey === monday
    );
    const length = (windows: CalendarWindow[]) =>
      windows.reduce((sum, w) => sum + (w.end - w.start), 0);
    fc.assert(
      fc.property(
        fc.array(fc.option(fc.constantFrom(1, 2), { nil: null }), {
          minLength: 2,
          maxLength: 4
        }),
        (hours) => {
          // the last station takes whatever the others leave
          const rows = [...hours, null].map((h, i) => ({
            workCenterId: `wc${i}`,
            hours: h
          }));
          const shares = rows.map((row) =>
            clipWindowsToStation(
              day,
              row.workCenterId,
              new Set([monday]),
              new Map([[monday, rows]]),
              TIME_ZONE
            )
          );
          const given = shares.reduce((sum, share) => sum + length(share), 0);
          expect(given).toBeCloseTo(length(day), 0);
          for (const [i, share] of shares.entries()) {
            for (const other of shares.slice(i + 1)) {
              expect(length(intersectWindows(share, other))).toBeCloseTo(0, 0);
            }
          }
        }
      ),
      { seed: 1, numRuns: RUNS }
    );
  });
});

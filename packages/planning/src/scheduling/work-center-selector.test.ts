// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { composePlacementNote } from "./conflict-messages.ts";
import { loadAvailabilityWindows } from "./finite-context.ts";
import {
  buildAssignmentsByEmployee,
  buildPeopleByWorkCenter
} from "./people-utils.ts";
import { startedOperationHolds } from "./run-overlay.ts";
import {
  HOUR,
  makeContext,
  makeOp,
  makeSelector,
  NOW,
  OPEN,
  openCenters,
  place,
  utc,
  WINDOWS_END
} from "./selector-test-fixture.ts";
import type { ReservationInterval } from "./slot-allocator.ts";
import type { JobOperationDependency, ScheduledOperation } from "./types.ts";
import {
  applyWorkCenterSelections,
  type FiniteSchedulingContext,
  projectedFinishMs,
  WorkCenterSelector,
  workCenterPools
} from "./work-center-selector.ts";

/** Each operation after the one before it. */
const chain = (...ids: string[]): JobOperationDependency[] =>
  ids.slice(1).map((operationId, i) => ({
    jobId: "job-1",
    operationId,
    dependsOnId: ids[i]!
  }));

const gated = (processId: string, abilityId: string, abilityName: string) =>
  [processId, { abilityId, abilityName }] as const;

/** Mon–Fri 5–16 January, from `from` to `to` (UTC hours). */
const twoWorkWeeks = (from: string, to: string) =>
  ["05", "06", "07", "08", "09", "12", "13", "14", "15", "16"].map((d) => ({
    start: utc(`2026-01-${d}T${from}:00:00.000Z`),
    end: utc(`2026-01-${d}T${to}:00:00.000Z`)
  }));

describe("workCenterPools", () => {
  it("keeps only a process's active work centers at the location", () => {
    expect(
      workCenterPools(
        [
          { id: "p1", name: "Weld", workCenters: ["wc1", "wc-elsewhere"] },
          { id: "p2", name: null, workCenters: ["wc-elsewhere"] },
          { id: "p3", workCenters: null }
        ],
        [{ id: "wc1" }, { id: null }]
      )
    ).toEqual({
      workCentersByProcess: new Map([
        ["p1", ["wc1"]],
        ["p2", []]
      ]),
      processNames: new Map([["p1", "Weld"]]),
      activeWorkCenters: new Set(["wc1"])
    });
  });
});

// --- remaining-work netting at the selector level ---------------------------

it.each([
  // 4h of labor, half complete, setup already done
  ["a half-complete op with a production event books half the hours", 5, 2],
  ["an untouched op books the full standard hours", 0, 4]
])("%s", (_name, quantityComplete, hours) => {
  const { selections, reservations } = place(
    [
      makeOp({
        id: "op-1",
        workCenterId: "wc1",
        operationQuantity: 10,
        quantityComplete
      })
    ],
    makeContext({
      operationsWithEvents: new Set(quantityComplete ? ["op-1"] : [])
    })
  );
  expect(selections.get("op-1")).toMatchObject({
    placedStart: "2026-01-05T00:00:00.000Z",
    placedEnd: `2026-01-05T0${hours}:00:00.000Z`
  });
  expect(reservations).toMatchObject([
    { operationId: "op-1", resourceKind: "WorkCenter", workHours: hours }
  ]);
});

// --- load balancing across equivalent work centers --------------------------

it("two identical not-started ops spread across equivalent work centers", () => {
  // Both inherit wc1 from the SAME make method (the reported bug: two
  // identical jobs would stack on wc1); proc-1 runs on wc1 AND wc2.
  const { selections } = place(
    [
      makeOp({ id: "op-a", order: 1, workCenterId: "wc1" }),
      makeOp({ id: "op-b", order: 2, workCenterId: "wc1" })
    ],
    makeContext({ capacityByWorkCenter: openCenters("wc1", "wc2") }),
    { "proc-1": ["wc1", "wc2"] }
  );
  expect(
    new Set(["op-a", "op-b"].map((id) => selections.get(id)?.workCenterId))
  ).toEqual(new Set(["wc1", "wc2"]));
});

// --- pinned (manually scheduled) ops: no frozen window ----------------------

// --- unplaceable ops: non-binding placeholder reservations ------------------

// proc-gated requires the Timesaver ability, but NOBODY holds it: an op of it
// can never be staffed.

// --- manning board is a commitment (interpretation B): the any-qualified ------
// fallback must NOT pull a person off the station they're assigned to that day.

type Board = ReturnType<typeof buildPeopleByWorkCenter>;

const manned = (workCenterId: string, ...dates: string[]): Board =>
  buildPeopleByWorkCenter(
    dates.map((date) => ({
      workCenterId,
      employeeId: "brad",
      date,
      shiftId: null
    }))
  );

/** proc-1 is gated and brad is the only welder; he works `windows`, and the
 *  board is `board`. */
const bradWelds = (
  overrides: {
    board?: Board;
    windows?: { start: number; end: number }[];
    expiresAt?: string | null;
  } & Partial<FiniteSchedulingContext> = {}
) => {
  const {
    board = new Map(),
    windows = OPEN,
    expiresAt = null,
    ...context
  } = overrides;
  return makeContext({
    requirementByProcess: new Map([gated("proc-1", "ab1", "Weld")]),
    employeesByAbility: new Map([
      ["ab1", [{ employeeId: "brad", expiresAt, windows }]]
    ]),
    windowsByEmployee: new Map([["brad", windows]]),
    peopleByWorkCenter: board,
    assignmentsByEmployee: buildAssignmentsByEmployee(board),
    ...context
  });
};

/** A 2h welding op on wc1. */

// --- "Require staffing to schedule" (per-location policy) --------------------

// --- ops the selector cannot place on any work center -----------------------

it.each([
  ["has no process", null],
  ["has a process no work center at the location runs", "proc-unrun"]
])(
  "an op that %s carries a conflict and still holds back its successor",
  (_label, processId) => {
    const { selections } = place(
      [
        makeOp({ id: "op-a", processId }),
        // runs on wc1: its process has no pool, so it falls back to its center
        makeOp({ id: "op-b", workCenterId: "wc1", order: 1 })
      ],
      makeContext({ dependencies: chain("op-a", "op-b") })
    );

    expect(selections.get("op-a")).toEqual({
      workCenterId: null,
      priority: 0,
      error: expect.any(String),
      placeholderEnd: "2026-01-05T04:00:00.000Z",
      conflict: expect.any(String)
    });
    // op-a's 4h of work, counted from now (00:00) in calendar time like a
    // placeholder, ends 04:00; op-b may not start before then.
    expect(selections.get("op-b")).toEqual({
      workCenterId: "wc1",
      priority: 0,
      placedStart: "2026-01-05T04:00:00.000Z",
      placedEnd: "2026-01-05T08:00:00.000Z",
      conflict: null
    });
  }
);

it.each([
  ["first", "op-a"],
  ["in the middle", "op-b"],
  ["last", "op-c"]
])(
  "an op with no work center %s in its job counts in the projected finish and stays unplaced",
  (_label, noWorkCenterId) => {
    // Three 4h ops in a chain on wc1; the chosen one has no process, so no
    // work center.
    const ids = ["op-a", "op-b", "op-c"];
    const ops = ids.map((id, order) =>
      makeOp({
        id,
        order,
        processId: id === noWorkCenterId ? null : "proc-1",
        workCenterId: id === noWorkCenterId ? null : "wc1"
      })
    );
    const { selections, reservations } = place(
      ops,
      makeContext({ dependencies: chain(...ids) })
    );

    // 3 × 4h from 00:00, the unplaced op counted for its work content.
    expect(projectedFinishMs(selections.values(), reservations)).toBe(
      NOW + 12 * HOUR
    );
    // It is still not placed: no dates, a conflict.
    const applied = applyWorkCenterSelections(
      new Map(ops.map((op) => [op.id, op])),
      selections
    ).get(noWorkCenterId);
    expect([
      applied?.startDate,
      applied?.projectedCompletionAt,
      applied?.hasConflict,
      applied?.workCenterId
    ]).toEqual([null, undefined, true, null]);
  }
);

// --- pinned outside processing ----------------------------------------------

/** Anodizing at a supplier, away 7–9 January, pinned. */
const outsideOp = (overrides: Partial<ScheduledOperation> = {}) =>
  makeOp({
    id: "op-out",
    order: 1,
    description: "Anodize",
    processId: "proc-out",
    operationType: "Outside Processing",
    manuallyScheduled: true,
    startDate: "2026-01-07",
    dueDate: "2026-01-09",
    ...overrides
  });

it.each([
  [
    "on time when the job is due the day the supplier returns it",
    "2026-01-09",
    null
  ],
  [
    "late when the job is due before the supplier returns it",
    "2026-01-08",
    expect.any(String)
  ]
])(
  "a pinned outside op counts in the forecast and is %s",
  (_label, jobDueDate, conflict) => {
    const selections = makeSelector(
      makeContext({ timeZone: "America/Chicago" })
    ).selectWorkCentersForOperations(
      // It still carries the in-house machine it had before it went outside.
      [outsideOp({ workCenterId: "wc-7" })],
      { jobDueDate }
    );

    // The pinned window in the factory's day (CST, UTC-6): from the start of
    // 2026-01-07 to the last instant of 2026-01-09.
    expect(selections.get("op-out")).toEqual({
      workCenterId: null,
      priority: 0,
      placedStart: "2026-01-07T06:00:00.000Z",
      placedEnd: "2026-01-10T05:59:59.999Z",
      conflict
    });
  }
);

// --- work centers at another location ----------------------------------------

/**
 * One job's run at loc-plant, as the engine builds it: the selector's pool, then
 * the capacity set `loadAvailabilityWindows` loads. wc-hq runs the process too
 * but sits at another location (the read of active work centers is per
 * location).
 */
async function runAtPlant(
  status: ScheduledOperation["status"],
  processCenters: string[]
) {
  const selector = new WorkCenterSelector(
    workCenterPools(
      [{ id: "proc-1", name: "Welding", workCenters: processCenters }],
      [{ id: "wc-plant" }]
    )
  );
  const operation = makeOp({ id: "op-1", workCenterId: "wc-hq", status });
  const availability = await loadAvailabilityWindows({
    provider: {
      getWorkCenterCalendars: async (ids: string[]) =>
        new Map(ids.map((id) => [id, OPEN])),
      getWorkCenterOutages: async () => new Map(),
      getLocationCalendarWindows: async () => OPEN
    },
    workCenterSelector: selector,
    operations: [operation],
    locationId: "loc-plant",
    now: NOW
  });
  selector.setFiniteContext(
    makeContext({
      capacityByWorkCenter: openCenters(...availability.workCenterIds)
    })
  );
  const selection = selector
    .selectWorkCentersForOperations([operation], { jobDueDate: null })
    .get("op-1");
  return {
    selection,
    bookedOn: selector.getPlannedReservations().map((r) => r.resourceId)
  };
}

it.each(["Ready", "In Progress"] as const)(
  "a %s op books only the process's work centers at its own location",
  async (status) => {
    const { selection, bookedOn } = await runAtPlant(status, [
      "wc-hq",
      "wc-plant"
    ]);
    expect([selection?.workCenterId, bookedOn]).toEqual([
      "wc-plant",
      ["wc-plant"]
    ]);
  }
);

// --- why the op after a predecessor starts when it does ----------------------

it.each<[string, ReservationInterval[], boolean]>([
  ["waited for its predecessor when only closed hours sat between", [], true],
  [
    "waited for the work center when another job held it after the predecessor",
    [
      {
        startAt: utc("2026-01-12T14:00:00.000Z"),
        endAt: utc("2026-01-12T16:00:00.000Z"),
        readableJobId: "J000009"
      }
    ],
    false
  ]
])(
  "the op after a pinned outside op %s",
  (_label, reservations, waitedForPredecessor) => {
    const selector = makeSelector(
      makeContext({
        timeZone: "America/Chicago",
        // Mon–Fri 08:00–16:00 in Chicago (UTC-6 in January).
        capacityByWorkCenter: new Map([
          [
            "wc1",
            {
              workCenter: { id: "wc1" },
              windows: twoWorkWeeks("14", "22"),
              reservations
            }
          ]
        ]),
        dependencies: chain("op-out", "op-b")
      })
    );
    // Back from the supplier at the end of Friday 2026-01-09; the next
    // working instant is Monday 08:00.
    selector.selectWorkCentersForOperations(
      [outsideOp(), makeOp({ id: "op-b", order: 2, workCenterId: "wc1" })],
      { jobDueDate: "2026-01-09" }
    );

    const note = selector
      .getPlannedReservations()
      .find((r) => r.operationId === "op-b")?.scheduleNote;
    const predecessorNote = composePlacementNote(
      { kind: "inherited-delay", predecessorDescription: "Anodize" },
      0
    );
    expect(note === predecessorNote).toBe(waitedForPredecessor);
  }
);

// --- an op with no work center runs on the location's calendar ---------------

it("an op with no work center and no work still makes its successor wait for its predecessor", () => {
  const { selections } = place(
    [
      makeOp({ id: "op-a", order: 1, workCenterId: "wc1" }),
      // No process and no hours: nowhere to run and nothing to lay down.
      makeOp({ id: "op-b", order: 2, processId: null, laborTime: 0 }),
      makeOp({ id: "op-c", order: 3, workCenterId: "wc2", laborTime: 2 })
    ],
    makeContext({
      capacityByWorkCenter: openCenters("wc1", "wc2"),
      dependencies: chain("op-a", "op-b", "op-c")
    })
  );
  expect([
    selections.get("op-a")?.placedEnd,
    selections.get("op-c")?.placedStart
  ]).toEqual(["2026-01-05T04:00:00.000Z", "2026-01-05T04:00:00.000Z"]);
});

// --- a running op is not placed after its unfinished predecessors -----------

// --- an operator clocked into a running op ------------------------------------

/**
 * brad, the only welder, is on the board at wc-board today but clocked into
 * job-2's running weld on wc-run (an open Labor event).
 */
const clockedInContext = (
  reservationsByEmployee = new Map<string, ReservationInterval[]>()
) =>
  bradWelds({
    board: manned("wc-board", "2026-01-05"),
    capacityByWorkCenter: openCenters("wc-run", "wc-board"),
    reservationsByEmployee,
    clockedInByOperation: new Map([["op-run", ["brad"]]])
  });

const placedOn = (op: ScheduledOperation, ctx: FiniteSchedulingContext) => {
  const s = place([op], ctx).selections.get(op.id);
  return [s?.workCenterId, s?.placedStart, s?.placedEnd, s?.conflict];
};

const waitsForBrad = [
  "wc-board",
  "2026-01-05T03:00:00.000Z",
  "2026-01-05T05:00:00.000Z",
  null
];

it("an earlier job's op at the operator's board station waits for their hold on the running op", () => {
  const holds = startedOperationHolds({
    operations: [
      {
        jobId: "job-2",
        readableJobId: "J2",
        workCenterId: "wc-run",
        hours: 3,
        attendedHours: 3,
        employeeIds: ["brad"]
      }
    ],
    windowsByWorkCenter: new Map([["wc-run", OPEN]]),
    reservations: [],
    now: NOW,
    horizonEnd: WINDOWS_END,
    timeZone: "UTC"
  });
  const ctx = clockedInContext(
    new Map([
      [
        "brad",
        holds
          .filter((h) => h.resourceKind === "Employee")
          .map((h) => ({ startAt: h.startAt, endAt: h.endAt }))
      ]
    ])
  );
  const other = makeOp({
    id: "op-other",
    workCenterId: "wc-board",
    laborTime: 2
  });
  expect(placedOn(other, ctx)).toEqual(waitsForBrad);
});

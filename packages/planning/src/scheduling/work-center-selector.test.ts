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
import type {
  JobOperationDependency,
  PlannedReservation,
  ScheduledOperation
} from "./types.ts";
import {
  applyWorkCenterSelections,
  type FiniteSchedulingContext,
  hasPreassignedWorkCenter,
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

const bookedPeople = (reservations: PlannedReservation[]) =>
  reservations
    .filter((r) => r.resourceKind === "Employee")
    .map((r) => r.resourceId);

/** Mon–Fri 5–16 January, from `from` to `to` (UTC hours). */
const twoWorkWeeks = (from: string, to: string) =>
  ["05", "06", "07", "08", "09", "12", "13", "14", "15", "16"].map((d) => ({
    start: utc(`2026-01-${d}T${from}:00:00.000Z`),
    end: utc(`2026-01-${d}T${to}:00:00.000Z`)
  }));

it.each([
  ["wc-1", true],
  [null, false],
  [undefined, false],
  ["", false]
])("a pre-assigned work center of %s counts: %s", (workCenterId, expected) => {
  expect(hasPreassignedWorkCenter(workCenterId)).toBe(expected);
});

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

it("materialReadyAt floors the placement", () => {
  const startOf = (materialReadyAt?: number) =>
    place(
      [makeOp({ id: "op-1", workCenterId: "wc1", materialReadyAt })],
      makeContext()
    ).selections.get("op-1")?.placedStart;
  expect(startOf()).toBe("2026-01-05T00:00:00.000Z");
  expect(startOf(NOW + 3 * 24 * HOUR)).toBe("2026-01-08T00:00:00.000Z");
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

it("a started op stays pinned to its work center (no rebalancing)", () => {
  // wc1 is heavily loaded, so an idle wc2 would finish sooner...
  const capacityByWorkCenter = openCenters("wc1", "wc2");
  capacityByWorkCenter
    .get("wc1")!
    .reservations.push({ startAt: NOW, endAt: NOW + 5 * 24 * HOUR });
  // ...but this op is already In Progress on wc1, so it must NOT move to wc2.
  const { selections } = place(
    [makeOp({ id: "op-1", workCenterId: "wc1", status: "In Progress" })],
    makeContext({ capacityByWorkCenter }),
    { "proc-1": ["wc1", "wc2"] }
  );
  expect(selections.get("op-1")?.workCenterId).toBe("wc1");
});

// --- pinned (manually scheduled) ops: no frozen window ----------------------

it("a pinned op is placed like any other and keeps its due date (no frozen window)", () => {
  // Pinned to 2026-08-11 — under dual dates the pin owns the need-by TARGET,
  // not the placement: forward-ASAP still places the op as early as it can.
  const op = makeOp({
    id: "op-pin",
    workCenterId: "wc1",
    manuallyScheduled: true,
    dueDate: "2026-08-11"
  });
  const { selections, reservations } = place([op], makeContext());

  // The placement books real capacity; the pinned span reserves nothing.
  expect(reservations).toMatchObject([
    { operationId: "op-pin", startAt: NOW, endAt: NOW + 4 * HOUR }
  ]);
  // Applying the selection records the forecast; the pinned dueDate survives.
  expect(
    applyWorkCenterSelections(new Map([["op-pin", op]]), selections).get(
      "op-pin"
    )
  ).toMatchObject({
    startDate: "2026-01-05",
    projectedCompletionAt: "2026-01-05T04:00:00.000Z",
    dueDate: "2026-08-11"
  });
});

// --- unplaceable ops: non-binding placeholder reservations ------------------

// proc-gated requires the Timesaver ability, but NOBODY holds it: an op of it
// can never be staffed.
const nobodyQualified = {
  requirementByProcess: new Map([gated("proc-gated", "ab1", "Timesaver")]),
  employeesByAbility: new Map()
};

it("an unplaceable gated op emits a placeholder reservation that holds no capacity", () => {
  const { selections, reservations } = place(
    [
      makeOp({ id: "op-1", processId: "proc-gated", workCenterId: "wc1" }),
      // a later op, independent of it, on the same work center
      makeOp({ id: "op-2", workCenterId: "wc1", order: 1 })
    ],
    makeContext(nobodyQualified)
  );

  // A conflict, a fallback work center, NO real placement.
  expect(selections.get("op-1")).toMatchObject({
    workCenterId: "wc1",
    conflict: expect.stringContaining("No qualified operator")
  });
  expect(selections.get("op-1")?.placedStart).toBeUndefined();
  expect(selections.get("op-1")?.placedEnd).toBeUndefined();
  // The Forecast shows it: at the earliest start, its full work content.
  expect(reservations.find((r) => r.operationId === "op-1")).toMatchObject({
    isPlaceholder: true,
    resourceId: "wc1",
    startAt: NOW,
    endAt: NOW + 4 * HOUR,
    workHours: 4
  });
  // It never pushes other work out.
  expect(selections.get("op-2")?.placedStart).toBe("2026-01-05T00:00:00.000Z");
});

it("a successor waits for an unplaceable predecessor's placeholder", () => {
  const { selections } = place(
    [
      makeOp({ id: "op-1", processId: "proc-gated", workCenterId: "wc1" }),
      makeOp({ id: "op-2", workCenterId: "wc2", laborTime: 2 })
    ],
    makeContext({
      ...nobodyQualified,
      capacityByWorkCenter: openCenters("wc1", "wc2"),
      dependencies: chain("op-1", "op-2")
    })
  );
  expect(selections.get("op-2")).toMatchObject({
    placedStart: "2026-01-05T04:00:00.000Z",
    placedEnd: "2026-01-05T06:00:00.000Z"
  });
});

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
function placeWeld(
  ctx: FiniteSchedulingContext,
  overrides: Partial<ScheduledOperation> = {}
) {
  const { selections, reservations } = place(
    [makeOp({ id: "op-1", workCenterId: "wc1", laborTime: 2, ...overrides })],
    ctx,
    { "proc-1": ["wc1"] }
  );
  return { selection: selections.get("op-1"), reservations };
}

const placedAtOnce = {
  placedStart: "2026-01-05T00:00:00.000Z",
  conflict: null
};

it("a qualification that lapses before the machine is free leaves the gated op unschedulable", () => {
  // brad is qualified at the op's earliest start (Jan 5), but his
  // qualification ends on Jan 6 and wc1 is closed until Jan 7. Booking him on
  // Jan 7 schedules work he may no longer do (MES refuses the start).
  const capacityByWorkCenter = openCenters("wc1");
  capacityByWorkCenter.get("wc1")!.windows = [
    {
      start: utc("2026-01-07T00:00:00.000Z"),
      end: utc("2026-01-08T00:00:00.000Z")
    }
  ];
  const { selection } = placeWeld(
    bradWelds({
      windows: [{ start: NOW, end: utc("2026-01-10T00:00:00.000Z") }],
      expiresAt: "2026-01-06",
      capacityByWorkCenter
    })
  );
  expect(selection?.placedStart).toBeUndefined();
  expect(selection?.conflict).toEqual(expect.any(String));
});

it("a person on the board is not pulled to another station by the fallback", () => {
  const { selection, reservations } = placeWeld(
    bradWelds({ board: manned("wc2", "2026-01-05") })
  );

  // The reason names the cause: the one welder is committed elsewhere.
  expect(selection?.conflict).toContain("Weld");
  expect(selection?.conflict).toContain("manning board");
  expect(selection?.placedStart).toBeUndefined();
  // Never double-booked onto wc1, and still on the Forecast as unschedulable.
  expect(reservations).toMatchObject([
    {
      operationId: "op-1",
      resourceKind: "WorkCenter",
      resourceId: "wc1",
      isPlaceholder: true
    }
  ]);
});

it("gated work with no hands-on time places machine-only when nobody is free", () => {
  const { selection } = placeWeld(
    bradWelds({ board: manned("wc2", "2026-01-05") }),
    { laborTime: 0, machineTime: 2 }
  );
  expect(selection).toMatchObject(placedAtOnce);
});

it("a person with no assignment floats to another station's fallback", () => {
  const { selection, reservations } = placeWeld(bradWelds());
  expect(selection).toMatchObject(placedAtOnce);
  expect(bookedPeople(reservations)).toEqual(["brad"]);
});

it("a managed person is not shoved onto an unmanned weekend to staff another station", () => {
  // Regression: a per-DATE commitment clip left the person free on the days they
  // were NOT manned (nights/weekends), so the fallback quietly scheduled the op
  // FAR in the future on one of those days and re-booked the person there — the
  // op then fell outside the current week and read as "missing" on the Forecast.
  // The board is a whole-horizon commitment: a person manned at DMU all week is
  // never a Timesaver floater, so Timesaver's op is an in-window placeholder.
  const week = [{ start: NOW, end: utc("2026-01-12T00:00:00.000Z") }];
  const board = manned(
    "wc-dmu",
    "2026-01-05",
    "2026-01-06",
    "2026-01-07",
    "2026-01-08",
    "2026-01-09"
  );
  const brad = [{ employeeId: "brad", expiresAt: null, windows: week }];
  const capacityByWorkCenter = openCenters("wc-dmu", "wc-ts");
  for (const center of capacityByWorkCenter.values()) center.windows = week;

  const { selections, reservations } = place(
    [
      makeOp({
        id: "op-weld",
        processId: "proc-weld",
        workCenterId: "wc-dmu",
        order: 1
      }),
      makeOp({
        id: "op-clean",
        processId: "proc-clean",
        workCenterId: "wc-ts",
        order: 2,
        laborTime: 2
      })
    ],
    makeContext({
      capacityByWorkCenter,
      requirementByProcess: new Map([
        gated("proc-weld", "ab-weld", "Weld"),
        gated("proc-clean", "ab-clean", "Clean")
      ]),
      employeesByAbility: new Map([
        ["ab-weld", brad],
        ["ab-clean", brad]
      ]),
      dependencies: chain("op-weld", "op-clean"),
      windowsEnd: week[0]!.end,
      peopleByWorkCenter: board,
      assignmentsByEmployee: buildAssignmentsByEmployee(board),
      windowsByEmployee: new Map([["brad", week]]),
      locationWindows: []
    }),
    { "proc-weld": ["wc-dmu"], "proc-clean": ["wc-ts"] }
  );

  // Weld places on Brad's manned station; Clean CANNOT (Brad is spoken for).
  expect(selections.get("op-weld")?.workCenterId).toBe("wc-dmu");
  expect(selections.get("op-clean")?.conflict).toEqual(expect.any(String));
  // Clean's only row is a placeholder right after Weld, in the week; Brad is
  // NEVER booked onto Timesaver.
  expect(
    reservations.filter((r) => r.operationId === "op-clean")
  ).toMatchObject([
    {
      resourceKind: "WorkCenter",
      isPlaceholder: true,
      startAt: NOW + 4 * HOUR
    }
  ]);
});

// --- "Require staffing to schedule" (per-location policy) --------------------

it("requiresStaffing OFF: a gated op still uses an unmanned floater", () => {
  const { selection, reservations } = placeWeld(
    bradWelds({ requiresStaffing: false })
  );
  expect(selection).toMatchObject(placedAtOnce);
  expect(bookedPeople(reservations)).toEqual(["brad"]);
});

it("requiresStaffing ON: a gated op is NOT scheduled on an unmanned floater", () => {
  const { selection, reservations } = placeWeld(
    bradWelds({ requiresStaffing: true })
  );
  expect(selection?.conflict).toEqual(expect.any(String));
  expect(selection?.placedStart).toBeUndefined();
  // the op surfaces as an unschedulable placeholder, with nobody booked
  expect(reservations).toMatchObject([
    { operationId: "op-1", resourceKind: "WorkCenter", isPlaceholder: true }
  ]);
});

it.each([
  ["a process that needs a qualified person", "gated"],
  ["any other process", "proc-1"]
])(
  "requiresStaffing ON: an op with nothing left to run is done where it stands, on %s",
  (_name, processId) => {
    const selection = place(
      [makeOp({ id: "op-1", processId, workCenterId: "wc1", laborTime: 0 })],
      makeContext({
        requiresStaffing: true,
        requirementByProcess: new Map([
          ["gated", { abilityId: "weld", abilityName: "Welding" }]
        ])
      }),
      { [processId]: ["wc1"] }
    ).selections.get("op-1");
    expect(selection).toMatchObject({
      workCenterId: "wc1",
      placedStart: new Date(NOW).toISOString(),
      placedEnd: new Date(NOW).toISOString(),
      conflict: null
    });
  }
);

it("an op with nothing left to run holds no moment on its machine", () => {
  // op-a is done but waits for op-x (wc2, 00:00–04:00), so it lands on wc1 at
  // 04:00 with no length. op-b's 6h on wc1 spans 04:00 and must still start at
  // 00:00: a finished op occupies nothing.
  const { selections } = place(
    [
      makeOp({ id: "op-x", workCenterId: "wc2" }),
      makeOp({ id: "op-a", workCenterId: "wc1", laborTime: 0, order: 1 }),
      makeOp({
        id: "op-b",
        jobId: "job-2",
        workCenterId: "wc1",
        laborTime: 6,
        order: 2
      })
    ],
    makeContext({
      capacityByWorkCenter: openCenters("wc1", "wc2"),
      dependencies: chain("op-x", "op-a")
    })
  );
  expect(
    ["op-a", "op-b"].map((id) => [
      selections.get(id)?.placedStart,
      selections.get(id)?.placedEnd
    ])
  ).toEqual([
    ["2026-01-05T04:00:00.000Z", "2026-01-05T04:00:00.000Z"],
    ["2026-01-05T00:00:00.000Z", "2026-01-05T06:00:00.000Z"]
  ]);
});

it.each([
  ["an UNSTAFFED, non-lights-out station schedules nothing", false],
  ["a lights-out (alwaysOn) station still runs unattended", true]
])("requiresStaffing ON, an ungated op: %s", (_name, alwaysOn) => {
  const capacityByWorkCenter = openCenters("wc1");
  capacityByWorkCenter.get("wc1")!.workCenter = { id: "wc1", alwaysOn };
  const selection = place(
    [makeOp({ id: "op-1", workCenterId: "wc1" })],
    makeContext({ requiresStaffing: true, capacityByWorkCenter })
  ).selections.get("op-1");
  expect([selection?.placedStart, Boolean(selection?.conflict)]).toEqual(
    alwaysOn ? ["2026-01-05T00:00:00.000Z", false] : [undefined, true]
  );
});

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

it("an op whose process runs nowhere here is not put on its stored work center at another location", async () => {
  const { selection, bookedOn } = await runAtPlant("Ready", ["wc-hq"]);
  expect([
    selection?.placedStart,
    selection?.error === selection?.conflict,
    bookedOn
  ]).toEqual([undefined, true, []]);
  // A planner reads the process by its name, not its id.
  expect(selection?.error).toContain("Welding");
  expect(selection?.error).not.toContain("proc-1");
});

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

it("an op with no work center lays its work on the location's working hours", () => {
  const { selections, reservations } = place(
    [
      // 40h with no process: no work center to run on.
      makeOp({ id: "op-a", order: 1, processId: null, laborTime: 40 }),
      makeOp({ id: "op-b", order: 2, workCenterId: "wc1", laborTime: 2 })
    ],
    makeContext({
      now: utc("2026-01-05T08:00:00.000Z"), // Monday 08:00
      // Mon–Fri 08:00–16:00 (8h a day), two weeks.
      locationWindows: twoWorkWeeks("08", "16"),
      dependencies: chain("op-a", "op-b")
    })
  );

  // Five 8h days: Friday 16:00, not 40 clock hours later (Wednesday 00:00).
  expect([
    selections.get("op-a")?.placeholderEnd,
    selections.get("op-b")?.placedStart,
    projectedFinishMs(selections.values(), reservations)
  ]).toEqual([
    "2026-01-09T16:00:00.000Z",
    "2026-01-09T16:00:00.000Z",
    utc("2026-01-09T18:00:00.000Z")
  ]);
});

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

it("a running op starts now ahead of its unstarted predecessor; its successor chains after it", () => {
  const { selections } = place(
    [
      makeOp({ id: "op-a", order: 1, workCenterId: "wc1", laborTime: 8 }),
      makeOp({
        id: "op-b",
        order: 2,
        workCenterId: "wc1",
        status: "In Progress"
      }),
      makeOp({ id: "op-c", order: 3, workCenterId: "wc2", laborTime: 2 })
    ],
    makeContext({
      capacityByWorkCenter: openCenters("wc1", "wc2"),
      dependencies: chain("op-a", "op-b", "op-c")
    })
  );

  // B is on its machine now; A waits for that machine; C follows B.
  expect(
    ["op-a", "op-b", "op-c"].map((id) => [
      id,
      selections.get(id)?.placedStart,
      selections.get(id)?.placedEnd
    ])
  ).toEqual([
    ["op-a", "2026-01-05T04:00:00.000Z", "2026-01-05T12:00:00.000Z"],
    ["op-b", "2026-01-05T00:00:00.000Z", "2026-01-05T04:00:00.000Z"],
    ["op-c", "2026-01-05T04:00:00.000Z", "2026-01-05T06:00:00.000Z"]
  ]);
});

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

it("the operator clocked into a running gated op works it even when the board has them elsewhere, and no later job takes them meanwhile", () => {
  const ctx = clockedInContext();
  const running = makeOp({
    id: "op-run",
    jobId: "job-2",
    workCenterId: "wc-run",
    status: "In Progress",
    laborTime: 3
  });
  expect(placedOn(running, ctx)).toEqual([
    "wc-run",
    "2026-01-05T00:00:00.000Z",
    "2026-01-05T03:00:00.000Z",
    null
  ]);
  // A later job's weld at the station the board has brad at waits for him.
  const other = makeOp({
    id: "op-other",
    jobId: "job-3",
    workCenterId: "wc-board",
    laborTime: 2
  });
  expect(placedOn(other, ctx)).toEqual(waitsForBrad);
});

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

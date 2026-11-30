// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assert, expect, it } from "vitest";
import type { BatchMemberInput, BatchToPlace } from "./batch-scheduler.ts";
import {
  batchBlockingReservations,
  planBatchPlacements
} from "./batch-scheduler.ts";
import type { LiveReservation } from "./master-data-provider.ts";
import {
  HOUR,
  makeContext,
  makeOp,
  makeSelector,
  NOW,
  utc
} from "./selector-test-fixture.ts";
import type { ScheduledOperation } from "./types.ts";

const HORIZON = utc("2027-01-05T00:00:00.000Z");
const MIN = 60_000;

function makeMember(
  overrides: Partial<BatchMemberInput> & { id: string; jobId: string }
): BatchMemberInput {
  return {
    setupSeconds: 600, // 10 min
    laborSeconds: 0,
    machineSeconds: 0,
    operationQuantity: 1,
    quantityComplete: 0,
    isOpen: true,
    predecessorEndMs: null,
    ...overrides
  };
}

// The spec's worked example: member effective runs 40/70/50 min, setups 10 each.
function workedExampleMembers(): BatchMemberInput[] {
  return [
    makeMember({ id: "op-a", jobId: "job-a", laborSeconds: 40 * 60 }),
    makeMember({ id: "op-b", jobId: "job-b", laborSeconds: 70 * 60 }),
    makeMember({ id: "op-c", jobId: "job-c", laborSeconds: 50 * 60 })
  ];
}

function makeBatch(
  overrides: Partial<BatchToPlace> & { id: string }
): BatchToPlace {
  return {
    readableId: "BAT000001",
    workCenterId: "wc1",
    candidateWorkCenterIds: [],
    batchType: "Sequential",
    hasAnyEvent: false,
    members: workedExampleMembers(),
    ...overrides
  };
}

function openWindows() {
  return new Map([["wc1", [{ start: NOW, end: HORIZON }]]]);
}

function plan(
  batches: BatchToPlace[],
  overrides: Partial<Parameters<typeof planBatchPlacements>[0]> = {}
) {
  return planBatchPlacements({
    batches,
    orderedJobIds: ["job-a", "job-b", "job-c"],
    now: NOW,
    horizonEnd: HORIZON,
    timeZone: "UTC",
    windowsByWorkCenter: openWindows(),
    reservationsByWorkCenter: new Map(),
    ...overrides
  });
}

it("a Sequential batch reserves setup(max) + Σ run — the spec's 170 minutes", () => {
  const { placements, reservations } = plan([makeBatch({ id: "b1" })]);

  expect(reservations.length).toBe(1);
  const r = reservations[0]!;
  expect(r.startAt).toEqual(NOW);
  expect(r.endAt - r.startAt).toEqual(170 * MIN); // 10 + (40+70+50)
  expect(r.batchId).toBe("b1");
  expect(r.workCenterId).toBe("wc1");
  expect(r.isPlaceholder).toBe(false);
  // deterministic anchor = min member op id
  expect(r.anchorOperationId).toBe("op-a");
  expect(r.anchorJobId).toBe("job-a");

  // every open member is pinned to the batch window
  for (const id of ["op-a", "op-b", "op-c"]) {
    const p = placements.get(id);
    assert(p, `${id} has a placement`);
    expect(p.startAt).toEqual(r.startAt);
    expect(p.endAt).toEqual(r.endAt);
    expect(p.conflict).toBeNull();
  }
});

it("a Simultaneous batch reserves setup(max) + max run — the spec's 80 minutes", () => {
  const { reservations } = plan([
    makeBatch({ id: "b1", batchType: "Simultaneous" })
  ]);
  expect(reservations.length).toBe(1);
  expect(reservations[0]!.endAt - reservations[0]!.startAt).toEqual(80 * MIN); // 10 + max(40,70,50)
});

it("one reservation regardless of member count; Done members are not pinned", () => {
  const { placements, reservations } = plan([
    makeBatch({
      id: "b1",
      members: [
        ...workedExampleMembers(),
        makeMember({
          id: "op-done",
          jobId: "job-a",
          laborSeconds: 99 * 60,
          isOpen: false
        })
      ]
    })
  ]);
  expect(reservations.length).toBe(1);
  // the Done member contributes no duration and gets no pin
  expect(reservations[0]!.endAt - reservations[0]!.startAt).toEqual(170 * MIN);
  expect(placements.has("op-done")).toBe(false);
  expect(placements.size).toBe(3);
});

it("hasAnyEvent drops the shared setup (setup-done rule)", () => {
  const { reservations } = plan([makeBatch({ id: "b1", hasAnyEvent: true })]);
  expect(reservations[0]!.endAt - reservations[0]!.startAt).toEqual(160 * MIN); // Σ runs only
});

it("two batches on one work center place sequentially in job order", () => {
  const early = makeBatch({ id: "b-early" }); // members job-a/b/c → rank 0
  const late = makeBatch({
    id: "b-late",
    readableId: "BAT000002",
    members: [makeMember({ id: "op-z", jobId: "job-z", laborSeconds: 30 * 60 })]
  }); // job-z not in the order → rank Infinity → placed second
  const { reservations } = plan([late, early], {
    orderedJobIds: ["job-a", "job-b", "job-c"]
  });

  expect(reservations.length).toBe(2);
  const first = reservations.find((r) => r.batchId === "b-early")!;
  const second = reservations.find((r) => r.batchId === "b-late")!;
  expect(first.startAt).toEqual(NOW);
  // the second batch waits for the first (capacity 1, in-memory accumulation)
  expect(
    second.startAt,
    "later batch starts after the earlier one ends"
  ).toBeGreaterThanOrEqual(first.endAt);
});

function liveReservation(
  overrides: Partial<LiveReservation> & { jobId: string }
): LiveReservation {
  return {
    resourceKind: "WorkCenter",
    resourceId: "wc1",
    startAt: NOW,
    endAt: NOW + 8 * 60 * MIN,
    readableJobId: overrides.jobId.toUpperCase(),
    jobOperationBatchId: null,
    ...overrides
  };
}

it("a batch places around other jobs and other batches, never around the bookings this run replaces", () => {
  const blocking = batchBlockingReservations({
    reservations: [
      liveReservation({ jobId: "job-a" }), // re-planned this run: replaced
      liveReservation({ jobId: "job-x", startAt: NOW + MIN }), // a job this run does not re-plan: blocks
      liveReservation({ jobId: "job-a", jobOperationBatchId: "b1" }), // this batch's old row
      liveReservation({ jobId: "job-q", jobOperationBatchId: "b-other" }), // another batch: blocks
      liveReservation({
        jobId: "job-x",
        resourceKind: "Employee",
        resourceId: "emp"
      })
    ],
    batchIds: ["b1"],
    rerunJobIds: ["job-a", "job-b", "job-c"]
  });

  expect(
    [...blocking.entries()].map(([wc, list]) => [
      wc,
      list.map((r) => r.readableJobId)
    ])
  ).toEqual([["wc1", ["JOB-X", "JOB-Q"]]]);
});

it("a re-planned job's previous booking does not push the batch later", () => {
  // The previous run booked job-a's own op on wc1 for 8h from NOW. This run
  // re-plans job-a, so the batch must still start at NOW, as it did before.
  const { reservations } = plan([makeBatch({ id: "b1" })], {
    reservationsByWorkCenter: batchBlockingReservations({
      reservations: [liveReservation({ jobId: "job-a" })],
      batchIds: ["b1"],
      rerunJobIds: ["job-a", "job-b", "job-c"]
    })
  });

  expect(reservations[0]?.startAt).toEqual(NOW);
});

it("no work center AND no candidates → skipped (members place individually)", () => {
  const { placements, reservations } = plan([
    makeBatch({ id: "b1", workCenterId: null, candidateWorkCenterIds: [] })
  ]);
  expect(reservations.length).toBe(0);
  expect(placements.size).toBe(0);
});

it("a batch without a work center auto-selects the emptier candidate (load balancing)", () => {
  // wc-busy holds a 3h reservation from NOW; wc-free is open. Earliest finish
  // picks wc-free, and the selection is reported for persistence.
  const busyStart = NOW;
  const busyEnd = NOW + 3 * 3_600_000;
  const { placements, reservations, selectedWorkCenters } = plan(
    [
      makeBatch({
        id: "b1",
        workCenterId: null,
        candidateWorkCenterIds: ["wc-busy", "wc-free"]
      })
    ],
    {
      windowsByWorkCenter: new Map([
        ["wc-busy", [{ start: NOW, end: HORIZON }]],
        ["wc-free", [{ start: NOW, end: HORIZON }]]
      ]),
      reservationsByWorkCenter: new Map([
        ["wc-busy", [{ startAt: busyStart, endAt: busyEnd }]]
      ])
    }
  );
  expect(reservations.length).toBe(1);
  expect(reservations[0]!.workCenterId).toBe("wc-free");
  expect(reservations[0]!.startAt).toEqual(NOW);
  expect(selectedWorkCenters.get("b1")).toBe("wc-free");
  expect(placements.get("op-a")!.workCenterId).toBe("wc-free");
});

it("auto-selection tie-breaks deterministically by work-center id", () => {
  const { reservations, selectedWorkCenters } = plan(
    [
      makeBatch({
        id: "b1",
        workCenterId: null,
        candidateWorkCenterIds: ["wc-b", "wc-a"]
      })
    ],
    {
      windowsByWorkCenter: new Map([
        ["wc-a", [{ start: NOW, end: HORIZON }]],
        ["wc-b", [{ start: NOW, end: HORIZON }]]
      ])
    }
  );
  expect(reservations[0]!.workCenterId).toBe("wc-a");
  expect(selectedWorkCenters.get("b1")).toBe("wc-a");
});

it("an assigned work center is never auto-reselected", () => {
  const { selectedWorkCenters } = plan([makeBatch({ id: "b1" })]);
  expect(selectedWorkCenters.size).toBe(0);
});

it("an all-done batch is skipped entirely", () => {
  const { placements, reservations } = plan([
    makeBatch({
      id: "b1",
      members: workedExampleMembers().map((m) => ({ ...m, isOpen: false }))
    })
  ]);
  expect(reservations.length).toBe(0);
  expect(placements.size).toBe(0);
});

it("the anchor honors persisted predecessor forecasts", () => {
  const predEnd = NOW + 5 * 3_600_000; // predecessor projected +5h
  const { reservations } = plan([
    makeBatch({
      id: "b1",
      members: [
        makeMember({
          id: "op-a",
          jobId: "job-a",
          laborSeconds: 40 * 60,
          predecessorEndMs: predEnd
        }),
        makeMember({ id: "op-b", jobId: "job-b", laborSeconds: 70 * 60 })
      ]
    })
  ]);
  expect(reservations[0]!.startAt).toEqual(predEnd);
});

it("no feasible slot degrades to a placeholder window that never blocks", () => {
  const blocked = makeBatch({ id: "b-blocked" });
  const following = makeBatch({
    id: "b-follows",
    readableId: "BAT000002",
    members: [makeMember({ id: "op-z", jobId: "job-a", laborSeconds: 30 * 60 })]
  });
  // wc1 has NO windows at all → allocation conflicts for both, and the
  // placeholder from the first must not stack the second later.
  const { placements, reservations } = plan([blocked, following], {
    windowsByWorkCenter: new Map()
  });

  expect(reservations.length).toBe(2);
  for (const r of reservations) {
    expect(r.isPlaceholder).toBe(true);
    expect(r.startAt).toEqual(NOW); // calendar window from the anchor
  }
  const p = placements.get("op-a")!;
  assert(p.conflict, "members carry the allocation conflict");
});

it("a zero-estimate batch still auto-selects and surfaces as a placeholder", () => {
  const { placements, reservations, selectedWorkCenters } = plan([
    makeBatch({
      id: "b1",
      workCenterId: null,
      candidateWorkCenterIds: ["wc1"],
      members: [
        makeMember({ id: "op-a", jobId: "job-a", setupSeconds: 0 }),
        makeMember({ id: "op-b", jobId: "job-b", setupSeconds: 0 })
      ]
    })
  ]);
  expect(reservations.length).toBe(1);
  const r = reservations[0]!;
  expect(r.isPlaceholder).toBe(true);
  expect(r.workHours).toBe(0); // honest: the placeholder holds no capacity
  expect(r.endAt, "the window is wide enough to draw").toBeGreaterThan(
    r.startAt
  );
  expect(selectedWorkCenters.get("b1")).toBe("wc1");
  const p = placements.get("op-a")!;
  expect(p.conflict, "members carry the no-estimate conflict").toContain(
    "no estimated time"
  );
});

// --- selector integration: members take the batch window --------------------

const batchWindowPlacement = (startAt: number, endAt: number) => ({
  batchId: "b1",
  batchReadableId: "BAT000001",
  workCenterId: "wc1",
  startAt,
  endAt,
  conflict: null
});

/** One job's run whose op-batch is in a batch holding `window`. */
function placeMember(
  operations: ScheduledOperation[],
  window: { startAt: number; endAt: number },
  jobDueDate: string | null = null
) {
  const selector = makeSelector(
    makeContext({
      dependencies: operations.slice(1).map((op, i) => ({
        jobId: "job-1",
        operationId: op.id,
        dependsOnId: operations[i]!.id
      }))
    })
  );
  const selections = selector.selectWorkCentersForOperations(operations, {
    jobDueDate,
    batchPlacements: new Map([
      ["op-batch", batchWindowPlacement(window.startAt, window.endAt)]
    ])
  });
  return {
    selections,
    member: selections.get("op-batch")!,
    reservations: selector.getPlannedReservations()
  };
}

const member = makeOp({ id: "op-batch", workCenterId: "wc1", laborTime: 1 });

it("a batched member takes the batch window verbatim, books no reservation, and chains its successor after the batch end", () => {
  const { selections, reservations } = placeMember(
    [member, makeOp({ id: "op-succ", workCenterId: "wc1", laborTime: 1 })],
    { startAt: NOW + 2 * HOUR, endAt: NOW + 5 * HOUR }
  );

  expect(selections.get("op-batch")).toMatchObject({
    placedStart: "2026-01-05T02:00:00.000Z",
    placedEnd: "2026-01-05T05:00:00.000Z",
    workCenterId: "wc1",
    conflict: null
  });
  // NO per-member reservation — the pre-pass owns the coalesced batch row.
  expect(reservations.map((r) => r.operationId)).toEqual(["op-succ"]);
  // The successor waits for the batch end.
  expect(selections.get("op-succ")?.placedStart).toBe(
    "2026-01-05T05:00:00.000Z"
  );
});

it("a predecessor freshly placed past the batch start flags a conflict on the member", () => {
  // The predecessor runs 4h from NOW; the batch window starts at NOW+1h — the
  // pre-pass anchored on a stale forecast, so the member must be flagged.
  const { member: placed } = placeMember(
    [
      makeOp({
        id: "op-pred",
        description: "Saw blanks",
        workCenterId: "wc1"
      }),
      member
    ],
    { startAt: NOW + HOUR, endAt: NOW + 2 * HOUR }
  );

  // It names the batch and the predecessor...
  expect(placed.conflict).toContain("BAT000001");
  expect(placed.conflict).toContain("Saw blanks");
  // ...and the window itself is still the batch's — pinned, not re-placed.
  expect(placed.placedStart).toBe("2026-01-05T01:00:00.000Z");
});

it.each([
  ["flags the member late past the job's due date", "2026-01-04", true],
  ["is on time on the job's due date", "2026-01-05", false]
])("a batch window %s", (_name, jobDueDate, late) => {
  const { conflict } = placeMember(
    [member],
    { startAt: NOW + HOUR, endAt: NOW + 2 * HOUR },
    jobDueDate
  ).member;
  expect(conflict).toEqual(late ? expect.stringContaining("BAT000001") : null);
});

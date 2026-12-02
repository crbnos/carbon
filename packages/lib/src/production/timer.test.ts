// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The shared timer Start and End (`@carbon/lib/production/timer`), which the
// MES buttons and the ERP's API and MCP tools run, over the in-memory client:
// what each refuses before it writes, and whose time a Start records.

import { describe, expect, it } from "vitest";
import {
  endOperationTimer,
  startOperationTimer,
  type TimerDeps
} from "./timer";
import {
  fakeClient,
  serialOperation,
  serialUnits
} from "./work-unit-test-fixture";

const op = "op_1";

/** A released job's untracked first operation; `extra` adds or replaces tables. */
function floor({
  jobStatus = "Ready",
  operation = {},
  extra = {}
}: {
  jobStatus?: string;
  operation?: Record<string, unknown>;
  extra?: Record<string, Record<string, unknown>[]>;
} = {}) {
  return fakeClient({
    jobOperation: [
      serialOperation({
        id: op,
        jobMakeMethodId: "jmm",
        later: false,
        serial: false,
        extra: operation
      })
    ],
    job: [{ id: "job", companyId: "co", status: jobStatus }],
    ...extra
  });
}

function depsOf(
  fake: ReturnType<typeof fakeClient>,
  {
    permitted = true,
    serviceRole = fake
  }: { permitted?: boolean; serviceRole?: ReturnType<typeof fakeClient> } = {}
) {
  const posted: string[][] = [];
  const deps: TimerDeps = {
    client: fake.client,
    serviceRole: serviceRole.client,
    db: () => {
      throw new Error("no machine time here");
    },
    permitted: () => permitted,
    numberUnit: async () => undefined,
    postEnded: async (ids) => {
      posted.push(ids);
    }
  };
  return { deps, posted };
}

const start = (
  fake: ReturnType<typeof fakeClient>,
  employeeId = "operator",
  input: { type?: "Labor" | "Machine"; workCenterId?: string } = {},
  permitted = true
) =>
  startOperationTimer(depsOf(fake, { permitted }).deps, {
    companyId: "co",
    employeeId,
    jobOperationId: op,
    type: input.type ?? "Labor",
    workCenterId: input.workCenterId
  });

/** An operation on `wc_1` whose process `wc_2` also runs. */
const onWorkCenter = () =>
  floor({
    operation: { workCenterId: "wc_1", processId: "proc_1" },
    extra: {
      workCenterProcess: [
        { workCenterId: "wc_2", processId: "proc_1", companyId: "co" }
      ],
      workCenter: [
        { id: "wc_1", companyId: "co" },
        { id: "wc_2", companyId: "co" },
        { id: "wc_other", companyId: "co" }
      ]
    }
  });

const eventWrites = (fake: ReturnType<typeof fakeClient>) =>
  fake.writes().filter((w) => w.table === "productionEvent");

describe("startOperationTimer", () => {
  it("records the time against the employee it is given", async () => {
    const fake = floor();
    const started = await start(fake, "caller");
    expect(started.ok).toBe(true);
    expect(eventWrites(fake)).toEqual([
      expect.objectContaining({
        op: "insert",
        values: expect.objectContaining({
          jobOperationId: op,
          type: "Labor",
          employeeId: "caller",
          createdBy: "caller",
          companyId: "co"
        })
      })
    ]);
  });

  it.each(["Draft", "Planned", "Completed", "Cancelled"])(
    "refuses an operation whose job is %s, before anything is written",
    async (jobStatus) => {
      const fake = floor({ jobStatus });
      const started = await start(fake);
      expect(started).toMatchObject({ ok: false, category: "rule" });
      expect(fake.writes()).toEqual([]);
    }
  );

  it("refuses an operation in a Planned batch even when its job is released", async () => {
    const fake = floor({
      operation: { jobOperationBatchId: "bat_1" },
      extra: {
        jobOperationBatch: [{ id: "bat_1", companyId: "co", status: "Planned" }]
      }
    });
    expect(await start(fake)).toMatchObject({ ok: false, category: "rule" });
    expect(fake.writes()).toEqual([]);
  });

  it("starts an operation in a released batch whose job is still Planned", async () => {
    const fake = floor({
      jobStatus: "Planned",
      operation: { jobOperationBatchId: "bat_1" },
      extra: {
        jobOperationBatch: [{ id: "bat_1", companyId: "co", status: "Active" }]
      }
    });
    expect((await start(fake)).ok).toBe(true);
    expect(eventWrites(fake)).toHaveLength(1);
  });

  it("refuses a work center blocked for maintenance", async () => {
    const fake = floor({
      operation: { workCenterId: "wc_1" },
      extra: {
        workCentersWithBlockingStatus: [
          {
            id: "wc_1",
            companyId: "co",
            isBlocked: true,
            blockingDispatchReadableId: "MD-1"
          }
        ]
      }
    });
    expect(await start(fake)).toMatchObject({ ok: false, category: "rule" });
    expect(fake.writes()).toEqual([]);
  });

  it("refuses a work center that does not run the operation's process", async () => {
    const fake = onWorkCenter();
    expect(
      await start(fake, "operator", { workCenterId: "wc_other" })
    ).toMatchObject({ ok: false, category: "rule" });
    expect(fake.writes()).toEqual([]);
  });

  it("starts on another work center that runs the operation's process", async () => {
    const fake = onWorkCenter();
    expect((await start(fake, "operator", { workCenterId: "wc_2" })).ok).toBe(
      true
    );
    expect(eventWrites(fake)).toEqual([
      expect.objectContaining({
        op: "insert",
        values: expect.objectContaining({ workCenterId: "wc_2" })
      })
    ]);
  });

  it("refuses a Machine press without production.jobs Create, before the press", async () => {
    const fake = onWorkCenter();
    const started = await start(fake, "operator", { type: "Machine" }, false);
    expect(started).toMatchObject({ ok: false, category: "forbidden" });
    expect(fake.writes()).toEqual([]);
  });

  it("refuses Outside Processing", async () => {
    const fake = floor({ operation: { operationType: "Outside Processing" } });
    expect(await start(fake)).toMatchObject({ ok: false, category: "rule" });
    expect(fake.writes()).toEqual([]);
  });

  it("marks a released batch member's Planned job In Progress with the service role", async () => {
    // The insert rule marks the operation, and a Ready job. A caller with
    // Create but not Edit would update no job row through RLS.
    const plannedMember = () =>
      floor({
        jobStatus: "Planned",
        operation: { jobOperationBatchId: "bat_1" },
        extra: {
          jobOperationBatch: [
            { id: "bat_1", companyId: "co", status: "Active" }
          ]
        }
      });
    const caller = plannedMember();
    const system = plannedMember();
    const { deps } = depsOf(caller, { serviceRole: system });
    const started = await startOperationTimer(deps, {
      companyId: "co",
      employeeId: "operator",
      jobOperationId: op,
      type: "Labor"
    });
    expect(started.ok).toBe(true);
    const jobWrites = (fake: ReturnType<typeof fakeClient>) =>
      fake.writes().filter((w) => w.table === "job");
    expect(jobWrites(caller)).toEqual([]);
    expect(jobWrites(system)).toEqual([
      {
        table: "job",
        op: "update",
        filters: [
          ["id", "job"],
          ["companyId", "co"],
          ["status", ["Draft", "Planned"]]
        ],
        values: { status: "In Progress", updatedBy: "operator" }
      }
    ]);
  });

  // A Start that moves a Draft or Planned job In Progress is a release no
  // release path saw, so the apps create the job's first article lots then.
  it.each([
    ["Planned", ["job"]],
    ["Ready", []]
  ] as const)(
    "runs the release follow-up only when the Start released a %s job",
    async (jobStatus, expected) => {
      const member = () =>
        floor({
          jobStatus,
          operation: { jobOperationBatchId: "bat_1" },
          extra: {
            jobOperationBatch: [
              { id: "bat_1", companyId: "co", status: "Active" }
            ]
          }
        });
      const caller = member();
      const { deps } = depsOf(caller, { serviceRole: member() });
      const released: string[] = [];
      deps.onJobReleased = async (jobId) => {
        released.push(jobId);
      };
      const started = await startOperationTimer(deps, {
        companyId: "co",
        employeeId: "operator",
        jobOperationId: op,
        type: "Labor"
      });
      expect(started.ok).toBe(true);
      expect(released).toEqual(expected);
    }
  );

  it("keeps the Start when the release follow-up throws", async () => {
    const member = () =>
      floor({
        jobStatus: "Draft",
        operation: { jobOperationBatchId: "bat_1" },
        extra: {
          jobOperationBatch: [
            { id: "bat_1", companyId: "co", status: "Active" }
          ]
        }
      });
    const { deps } = depsOf(member(), { serviceRole: member() });
    deps.onJobReleased = async () => {
      throw new Error("first articles failed");
    };
    const started = await startOperationTimer(deps, {
      companyId: "co",
      employeeId: "operator",
      jobOperationId: op,
      type: "Labor"
    });
    expect(started.ok).toBe(true);
  });

  it("refuses a Start on a unit without production.jobs Create, before anything is written", async () => {
    const fake = fakeClient({
      jobOperation: [
        serialOperation({ id: op, jobMakeMethodId: "jmm", later: false })
      ],
      job: [{ id: "job", companyId: "co", status: "Ready" }],
      trackedEntity: serialUnits("jmm", op, [{ id: "u1" }, { id: "u2" }])
    });
    const started = await start(fake, "operator", {}, false);
    expect(started).toMatchObject({ ok: false, category: "forbidden" });
    expect(fake.writes()).toEqual([]);
  });

  it("ends the operator's other open types in one update before an exclusive Start", async () => {
    const open = (id: string, type: string, employeeId: string) => ({
      id,
      companyId: "co",
      jobOperationId: op,
      type,
      employeeId,
      endTime: null
    });
    const withEvents = () =>
      floor({
        extra: {
          productionEvent: [
            open("own_setup", "Setup", "operator"),
            open("own_machine", "Machine", "operator"),
            open("colleague_setup", "Setup", "colleague")
          ]
        }
      });
    // A caller with Create but not Edit would end no row through RLS.
    const caller = withEvents();
    const fake = withEvents();
    const { deps, posted } = depsOf(caller, { serviceRole: fake });
    const started = await startOperationTimer(deps, {
      companyId: "co",
      employeeId: "operator",
      jobOperationId: op,
      type: "Labor",
      exclusive: true
    });
    expect(started.ok).toBe(true);
    expect(eventWrites(fake).filter((w) => w.op === "update")).toEqual([
      {
        table: "productionEvent",
        op: "update",
        filters: [
          ["jobOperationId", op],
          ["employeeId", "operator"],
          ["companyId", "co"],
          ["type", "neq.Labor"],
          ["endTime", null]
        ],
        values: { endTime: expect.any(String), updatedBy: "operator" }
      }
    ]);
    expect(eventWrites(caller).filter((w) => w.op === "update")).toEqual([]);
    expect(posted).toEqual([["own_setup", "own_machine"]]);
  });

  it("refuses an operation of another company as not found", async () => {
    const fake = floor({ operation: { companyId: "other" } });
    expect(await start(fake)).toMatchObject({
      ok: false,
      category: "notFound"
    });
    expect(fake.writes()).toEqual([]);
  });
});

describe("endOperationTimer", () => {
  const running = (endTime: string | null) =>
    floor({
      extra: {
        productionEvent: [
          {
            id: "ev_1",
            companyId: "co",
            jobOperationId: op,
            type: "Labor",
            workCenterId: null,
            employeeId: "operator",
            endTime
          }
        ]
      }
    });

  it("ends a running timer and posts it", async () => {
    const fake = running(null);
    const { deps, posted } = depsOf(fake);
    const ended = await endOperationTimer(deps, {
      companyId: "co",
      userId: "operator",
      eventId: "ev_1"
    });
    expect(ended).toMatchObject({ ok: true, endedEventIds: ["ev_1"] });
    const update = eventWrites(fake).find((w) => w.op === "update");
    // Only an open event ends: the update carries `endTime IS NULL`.
    expect(update?.filters).toEqual([
      ["id", "ev_1"],
      ["companyId", "co"],
      ["endTime", null]
    ]);
    expect(posted).toEqual([["ev_1"]]);
  });

  it("refuses an event that has already ended, writing nothing", async () => {
    const fake = running("2026-11-26T10:00:00Z");
    const { deps, posted } = depsOf(fake);
    const ended = await endOperationTimer(deps, {
      companyId: "co",
      userId: "operator",
      eventId: "ev_1"
    });
    expect(ended).toMatchObject({ ok: false, category: "conflict" });
    expect(fake.writes()).toEqual([]);
    expect(posted).toEqual([]);
  });

  const endAs = (userId: string, event: Record<string, unknown>) => {
    const fake = floor({
      extra: {
        productionEvent: [
          {
            id: "ev_1",
            companyId: "co",
            jobOperationId: op,
            workCenterId: null,
            endTime: null,
            ...event
          }
        ]
      }
    });
    const { deps, posted } = depsOf(fake);
    return {
      fake,
      posted,
      ended: endOperationTimer(deps, {
        companyId: "co",
        userId,
        eventId: "ev_1"
      })
    };
  };

  it("refuses to end another operator's Labor timer, writing nothing", async () => {
    const { fake, posted, ended } = endAs("intruder", {
      type: "Labor",
      employeeId: "operator"
    });
    expect(await ended).toMatchObject({ ok: false, category: "forbidden" });
    expect(fake.writes()).toEqual([]);
    expect(posted).toEqual([]);
  });

  it("ends the operator's own Labor timer", async () => {
    const { ended } = endAs("operator", {
      type: "Labor",
      employeeId: "operator"
    });
    expect(await ended).toMatchObject({ ok: true, endedEventIds: ["ev_1"] });
  });

  it("ends a Machine event another operator started", async () => {
    // Machine time is the machine's: with no work center it ends without a press.
    const { ended } = endAs("intruder", {
      type: "Machine",
      employeeId: "operator"
    });
    expect(await ended).toMatchObject({ ok: true, endedEventIds: ["ev_1"] });
  });

  it("refuses a Machine End without production.jobs Edit, before the press", async () => {
    const fake = floor({
      extra: {
        productionEvent: [
          {
            id: "ev_1",
            companyId: "co",
            jobOperationId: op,
            type: "Machine",
            workCenterId: "wc_1",
            endTime: null
          }
        ]
      }
    });
    const { deps, posted } = depsOf(fake, { permitted: false });
    const ended = await endOperationTimer(deps, {
      companyId: "co",
      userId: "operator",
      eventId: "ev_1"
    });
    expect(ended).toMatchObject({ ok: false, category: "forbidden" });
    expect(fake.writes()).toEqual([]);
    expect(posted).toEqual([]);
  });

  it("ends a timer on a job that is no longer released", async () => {
    const fake = floor({
      jobStatus: "Completed",
      extra: {
        productionEvent: [
          {
            id: "ev_1",
            companyId: "co",
            jobOperationId: op,
            type: "Labor",
            workCenterId: null,
            employeeId: "operator",
            endTime: null
          }
        ]
      }
    });
    const ended = await endOperationTimer(depsOf(fake).deps, {
      companyId: "co",
      userId: "operator",
      eventId: "ev_1"
    });
    expect(ended.ok).toBe(true);
  });
});

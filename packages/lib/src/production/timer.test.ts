// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The shared timer Start and End (`@carbon/lib/production/timer`), which the
// MES buttons and the ERP's API and MCP tools run, over the in-memory client:
// what each refuses before it writes, and whose time a Start records.

import { describe, expect, it } from "vitest";
import {
  autoStartOperationTimer,
  endIdleOperationTimers,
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

  it("starts the operator's own Labor on a unit without production.jobs Create", async () => {
    // A console operator's own grants decide, and an operator's role need not
    // hold Create on Jobs: their own time is theirs to clock.
    const inserted: string[] = [];
    const db = () => {
      const chain: unknown = new Proxy(() => chain, {
        get: (_, key) => {
          if (key === "then") return undefined;
          if (key === "insertInto")
            return (table: string) => (inserted.push(table), chain);
          if (key === "execute")
            return async (fn?: (trx: unknown) => unknown) =>
              typeof fn === "function" ? fn(chain) : [];
          if (key === "executeTakeFirstOrThrow")
            return async () => ({
              id: "ev_new",
              description: "Op",
              jobId: "job"
            });
          return () => chain;
        },
        apply: () => chain
      });
      return chain;
    };
    const unitOperation = () =>
      fakeClient({
        jobOperation: [
          serialOperation({ id: op, jobMakeMethodId: "jmm", later: false })
        ],
        job: [{ id: "job", companyId: "co", status: "Ready" }],
        trackedEntity: serialUnits("jmm", op, [{ id: "u1" }, { id: "u2" }])
      });
    const caller = unitOperation();
    const { deps } = depsOf(caller, {
      permitted: false,
      serviceRole: unitOperation()
    });
    const started = await startOperationTimer(
      { ...deps, db: db as unknown as TimerDeps["db"] },
      {
        companyId: "co",
        employeeId: "operator",
        jobOperationId: op,
        type: "Labor"
      }
    );
    expect(started).toMatchObject({ ok: true, unitId: "u1" });
    expect(inserted).toEqual([
      "productionEvent",
      "trackedActivity",
      "trackedActivityOutput"
    ]);
  });

  it("writes a Labor Start with no unit as the service role", async () => {
    const caller = floor();
    const system = floor();
    const { deps } = depsOf(caller, { permitted: false, serviceRole: system });
    const started = await startOperationTimer(deps, {
      companyId: "co",
      employeeId: "operator",
      jobOperationId: op,
      type: "Labor"
    });
    expect(started.ok).toBe(true);
    expect(eventWrites(caller)).toEqual([]);
    expect(eventWrites(system)).toHaveLength(1);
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

  it("ends the operator's own Labor timer as the service role", async () => {
    const event = {
      id: "ev_1",
      companyId: "co",
      jobOperationId: op,
      type: "Labor",
      workCenterId: null,
      employeeId: "operator",
      endTime: null
    };
    const caller = floor();
    const system = floor({ extra: { productionEvent: [event] } });
    const { deps } = depsOf(caller, { permitted: false, serviceRole: system });
    const ended = await endOperationTimer(deps, {
      companyId: "co",
      userId: "operator",
      eventId: "ev_1"
    });
    expect(ended).toMatchObject({ ok: true, endedEventIds: ["ev_1"] });
    expect(eventWrites(caller)).toEqual([]);
    expect(eventWrites(system)).toHaveLength(1);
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

describe("autoStartOperationTimer", () => {
  const autoStart = (fake: ReturnType<typeof fakeClient>) =>
    autoStartOperationTimer(depsOf(fake).deps, {
      companyId: "co",
      employeeId: "operator",
      jobOperationId: op
    });
  const times = { setupTime: 0, laborTime: 0, machineTime: 0 };

  it.each([
    [{ setupTime: 5, laborTime: 10 }, "Setup"],
    [{ laborTime: 10 }, "Labor"],
    [{}, "Labor"]
  ])(
    "starts the first planned type of an untouched operation (%o)",
    async (planned, type) => {
      const fake = floor({ operation: { ...times, ...planned } });
      expect(await autoStart(fake)).toMatchObject({
        ok: true,
        started: true,
        type
      });
      expect(eventWrites(fake)).toEqual([
        expect.objectContaining({
          op: "insert",
          values: expect.objectContaining({ type, employeeId: "operator" })
        })
      ]);
    }
  );

  it("starts nothing once anyone has clocked time on the operation", async () => {
    const fake = floor({
      operation: times,
      extra: {
        productionEvent: [
          {
            id: "ev_1",
            jobOperationId: op,
            companyId: "co",
            employeeId: "someone"
          }
        ]
      }
    });
    expect(await autoStart(fake)).toEqual({ ok: true, started: false });
    expect(fake.writes()).toEqual([]);
  });

  it.each([
    { status: "Done" },
    { status: "Canceled" },
    { jobOperationBatchId: "bat_1" }
  ])("starts nothing for %o", async (operation) => {
    const fake = floor({ operation: { ...times, ...operation } });
    expect(await autoStart(fake)).toEqual({ ok: true, started: false });
    expect(fake.writes()).toEqual([]);
  });

  it("refuses as a Start would on a job that is not released", async () => {
    const fake = floor({ jobStatus: "Draft", operation: times });
    expect(await autoStart(fake)).toMatchObject({
      ok: false,
      category: "rule"
    });
    expect(fake.writes()).toEqual([]);
  });
});

describe("endIdleOperationTimers", () => {
  /** A Kysely update chain that records its `set` and `where`s. */
  function fakeDb(ids: string[]) {
    const seen: { set?: Record<string, unknown>; where: unknown[][] } = {
      where: []
    };
    const eb = {
      fn: (name: string, args: unknown[]) => ({ fn: name, args }),
      ref: (column: string) => ({ ref: column }),
      val: (value: unknown) => value
    };
    const chain = {
      updateTable: () => chain,
      set: (build: (e: typeof eb) => Record<string, unknown>) => {
        seen.set = build(eb);
        return chain;
      },
      where: (...args: unknown[]) => {
        seen.where.push(args);
        return chain;
      },
      returning: () => chain,
      execute: async () => ids.map((id) => ({ id }))
    };
    return { db: () => chain as unknown as ReturnType<TimerDeps["db"]>, seen };
  }

  const settings = (minutes: number | null) =>
    fakeClient({
      companySettings: [{ id: "co", operationIdleTimeoutMinutes: minutes }]
    });

  it("refuses, and ends nothing, while the idle check is off", async () => {
    const { db, seen } = fakeDb(["e1"]);
    const posted: string[][] = [];
    const ended = await endIdleOperationTimers(
      {
        serviceRole: settings(null).client,
        db,
        postEnded: async (ids) => {
          posted.push(ids);
        }
      },
      { companyId: "co", userId: "operator", idleSeconds: 600 }
    );
    expect(ended).toMatchObject({ ok: false, category: "rule" });
    expect(seen.set).toBeUndefined();
    expect(posted).toEqual([]);
  });

  it("ends the operator's Setup and Labor at their last input, capped at the timeout", async () => {
    const { db, seen } = fakeDb(["e1", "e2"]);
    const posted: string[][] = [];
    const before = Date.now();
    const ended = await endIdleOperationTimers(
      {
        serviceRole: settings(10).client,
        db,
        postEnded: async (ids) => {
          posted.push(ids);
        }
      },
      // A screen claiming a day idle takes back no more than 10 min + window.
      { companyId: "co", userId: "operator", idleSeconds: 86_400 }
    );
    expect(ended).toEqual({ ok: true, endedEventIds: ["e1", "e2"] });
    expect(posted).toEqual([["e1", "e2"]]);

    const endTime = seen.set?.endTime as { fn: string; args: unknown[] };
    expect(endTime.fn).toBe("greatest");
    expect(endTime.args[0]).toEqual({ ref: "startTime" });
    const endMs = Date.parse(endTime.args[1] as string);
    expect(before - endMs).toBeLessThanOrEqual((10 * 60 + 120) * 1000);
    expect(before - endMs).toBeGreaterThan((10 * 60 + 119) * 1000);

    expect(seen.where).toContainEqual(["employeeId", "=", "operator"]);
    expect(seen.where).toContainEqual(["endTime", "is", null]);
    expect(seen.where).toContainEqual(["type", "in", ["Setup", "Labor"]]);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// One OEE device's sync: the read window it asks the provider for, and the
// Machine time it writes under the device lock.
//
// Each test's connection has foreign keys and triggers off: the load interceptor does not run, so the work
// center's loaded operation is set directly. The provider is the one fake (it
// is the HTTP boundary), and the wall clock is pinned.

import type { KyselyDatabase } from "@carbon/database/client";
import type { OeeProvider, OeeStateChange } from "@carbon/ee/oee";
import { syncOeeDevice } from "@packages/jobs/src/inngest/functions/integrations/oee-sync-device";
import {
  type Connect,
  connectWithoutTriggers,
  testId
} from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { CompiledQuery } from "kysely";
import { afterEach, beforeEach, describe, vi } from "vitest";

type Row = Record<string, unknown>;

/** A timestamptz column as a UTC ISO string, whatever the session timezone. */
const iso = (column: string) =>
  `to_char("${column}" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

const now = "2026-10-13T12:00:00.000Z";
const mappedAt = "2026-10-13T08:00:00.000Z";

async function deviceIn(connect: Connect) {
  const db = await connectWithoutTriggers(connect);
  const query = (text: string, values: unknown[] = []) =>
    db.executeQuery<Row>(CompiledQuery.raw(text, values));
  const run = testId();
  const id = (name: string) => `${run}-${name}`;
  const companyId = id("company");
  const workCenterId = id("wc");
  const deviceId = id("device");
  const operationId = id("op");

  const insert = (table: keyof KyselyDatabase & string, given: Row) =>
    db
      .insertInto(table)
      .values({ companyId, createdBy: "system", ...given } as never)
      .execute();

  /**
   * A work center with a mapped device and one job operation. `workCenter`
   * sets its loaded operation; `device` the device's sync state.
   */
  async function seed({
    workCenter = {},
    device = {},
    operation = {}
  }: {
    workCenter?: Row;
    device?: Row;
    operation?: Row;
  } = {}) {
    // The load lives in workCenterLoad; a seeded load is written there.
    const { loadedJobOperationId, loadedAt, ...workCenterColumns } = workCenter;
    await insert("workCenter", {
      id: workCenterId,
      name: "Mill",
      ...workCenterColumns
    });
    await insert("jobOperation", {
      id: operationId,
      jobId: id("job"),
      processId: id("process"),
      status: "In Progress",
      ...operation
    });
    // Triggers are off here, so the load the interceptor would write is
    // seeded directly.
    if (loadedJobOperationId && loadedAt) {
      await query(
        `INSERT INTO "workCenterLoad" ("companyId", "workCenterId", "jobOperationId", "loadedAt")
         VALUES ($1, $2, $3, $4)`,
        [companyId, workCenterId, loadedJobOperationId, loadedAt]
      );
    }
    await insert("workCenterDevice", {
      id: deviceId,
      workCenterId,
      integration: "sense",
      externalDeviceId: id("station"),
      deviceName: "Station",
      createdAt: mappedAt,
      ...device
    });
  }

  /** The device row as the sweep reads it. */
  async function readDevice() {
    return db
      .selectFrom("workCenterDevice")
      .selectAll()
      .where("id", "=", deviceId)
      .executeTakeFirstOrThrow();
  }

  /** A provider that returns fixed changes and records each read window. */
  function fakeProvider(
    changes: OeeStateChange[],
    onRead: () => Promise<void> = async () => undefined
  ) {
    const windows: { since: string; until: string }[] = [];
    const provider: OeeProvider = {
      id: "sense",
      validate: async () => ({ valid: true }),
      listDevices: async () => [],
      listStateChanges: async (_device, window) => {
        windows.push(window);
        await onRead();
        return changes;
      }
    };
    return { provider, windows };
  }

  async function sync(provider: OeeProvider) {
    return syncOeeDevice({
      db,
      provider,
      device: await readDevice(),
      minimumStateSeconds: 60
    });
  }

  async function machineEvents() {
    const result = await query(
      `SELECT "jobOperationId", "createdBy", "employeeId",
            ${iso("startTime")} AS "startTime", ${iso("endTime")} AS "endTime"
     FROM "productionEvent"
     WHERE "workCenterId" = $1 AND "type" = 'Machine'
     ORDER BY "startTime"`,
      [workCenterId]
    );
    return result.rows as Row[];
  }

  async function unattributedTime() {
    const result = await query(
      `SELECT ${iso("startTime")} AS "startTime", ${iso("endTime")} AS "endTime"
     FROM "unattributedMachineTime"
     WHERE "workCenterId" = $1
     ORDER BY "startTime"`,
      [workCenterId]
    );
    return result.rows as Row[];
  }

  async function deviceState() {
    const result = await query(
      `SELECT "currentState", ${iso("appliedThrough")} AS "appliedThrough",
            ${iso("lastEventAt")} AS "lastEventAt"
     FROM "workCenterDevice" WHERE "id" = $1`,
      [deviceId]
    );
    return result.rows[0] as Row;
  }

  return {
    query,
    id,
    companyId,
    workCenterId,
    deviceId,
    operationId,
    insert,
    seed,
    fakeProvider,
    sync,
    machineEvents,
    unattributedTime,
    deviceState
  };
}

describe("syncOeeDevice against a migrated database", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(now);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test("reads a first sync from 24 hours before the mapping", async ({
    connect
  }) => {
    const { seed, fakeProvider, sync } = await deviceIn(connect);
    await seed();
    const { provider, windows } = fakeProvider([]);

    await sync(provider);

    expect(windows).toEqual([
      { since: "2026-10-12T08:00:00.000Z", until: now }
    ]);
  });

  test("reads a later sync from 10 minutes before the last event", async ({
    connect
  }) => {
    const { seed, fakeProvider, sync } = await deviceIn(connect);
    await seed({
      device: {
        lastSyncedAt: "2026-10-13T11:58:00.000Z",
        lastEventAt: "2026-10-13T11:00:00.000Z"
      }
    });
    const { provider, windows } = fakeProvider([]);

    await sync(provider);

    expect(windows).toEqual([
      { since: "2026-10-13T10:50:00.000Z", until: now }
    ]);
  });

  test("opens a system Machine event on the loaded operation when the machine runs", async ({
    connect
  }) => {
    const {
      operationId,
      seed,
      fakeProvider,
      sync,
      machineEvents,
      unattributedTime,
      deviceState
    } = await deviceIn(connect);
    await seed({
      workCenter: {
        loadedJobOperationId: operationId,
        loadedAt: "2026-10-13T10:00:00.000Z"
      },
      device: {
        currentState: "Idle",
        currentStateAt: "2026-10-13T09:00:00.000Z",
        appliedThrough: "2026-10-13T09:00:00.000Z",
        lastEventAt: "2026-10-13T09:00:00.000Z",
        lastSyncedAt: "2026-10-13T11:58:00.000Z"
      }
    });
    const { provider } = fakeProvider([
      {
        externalEventId: "run",
        state: "Running",
        changedAt: "2026-10-13T11:00:00.000Z"
      }
    ]);

    const result = await sync(provider);

    expect(await machineEvents()).toEqual([
      {
        jobOperationId: operationId,
        createdBy: "system",
        employeeId: null,
        startTime: "2026-10-13T11:00:00.000Z",
        endTime: null
      }
    ]);
    // An open event has nothing to post yet.
    expect(result.endedEventIds).toEqual([]);
    expect(await unattributedTime()).toEqual([]);
    expect(await deviceState()).toEqual({
      currentState: "Running",
      appliedThrough: "2026-10-13T11:00:00.000Z",
      lastEventAt: "2026-10-13T11:00:00.000Z"
    });
  });

  test("does not plan a change stored at or before appliedThrough", async ({
    connect
  }) => {
    const {
      id,
      workCenterId,
      operationId,
      insert,
      seed,
      fakeProvider,
      sync,
      machineEvents,
      deviceState
    } = await deviceIn(connect);
    await seed({
      workCenter: {
        loadedJobOperationId: operationId,
        loadedAt: "2026-10-13T09:00:00.000Z"
      },
      device: {
        currentState: "Running",
        currentStateAt: "2026-10-13T10:00:00.000Z",
        appliedThrough: "2026-10-13T11:00:00.000Z",
        lastEventAt: "2026-10-13T11:00:00.000Z",
        lastSyncedAt: "2026-10-13T11:58:00.000Z"
      }
    });
    await insert("productionEvent", {
      id: id("running"),
      jobOperationId: operationId,
      workCenterId,
      type: "Machine",
      startTime: "2026-10-13T10:00:00.000Z"
    });
    // Stored late: the provider reports a stop older than what was applied.
    const { provider } = fakeProvider([
      {
        externalEventId: "late-stop",
        state: "Idle",
        changedAt: "2026-10-13T10:30:00.000Z"
      }
    ]);

    await sync(provider);

    // Planned, the stop would have ended the event at 10:30.
    expect(await machineEvents()).toEqual([
      {
        jobOperationId: operationId,
        createdBy: "system",
        employeeId: null,
        startTime: "2026-10-13T10:00:00.000Z",
        endTime: null
      }
    ]);
    expect(await deviceState()).toEqual({
      currentState: "Running",
      appliedThrough: "2026-10-13T11:00:00.000Z",
      lastEventAt: "2026-10-13T11:00:00.000Z"
    });
  });

  test("writes no time for a device removed while the provider was read", async ({
    connect
  }) => {
    const {
      query,
      deviceId,
      operationId,
      seed,
      fakeProvider,
      sync,
      machineEvents,
      unattributedTime
    } = await deviceIn(connect);
    await seed({
      workCenter: {
        loadedJobOperationId: operationId,
        loadedAt: "2026-10-13T10:00:00.000Z"
      },
      device: {
        currentState: "Idle",
        currentStateAt: "2026-10-13T09:00:00.000Z",
        appliedThrough: "2026-10-13T09:00:00.000Z",
        lastEventAt: "2026-10-13T09:00:00.000Z",
        lastSyncedAt: "2026-10-13T11:58:00.000Z"
      }
    });
    const { provider } = fakeProvider(
      [
        {
          externalEventId: "run",
          state: "Running",
          changedAt: "2026-10-13T11:00:00.000Z"
        }
      ],
      async () => {
        await query(`DELETE FROM "workCenterDevice" WHERE "id" = $1`, [
          deviceId
        ]);
      }
    );

    await sync(provider);

    expect(await machineEvents()).toEqual([]);
    expect(await unattributedTime()).toEqual([]);
  });

  test("closes an open system event where its Canceled operation was unloaded", async ({
    connect
  }) => {
    const {
      query,
      id,
      companyId,
      workCenterId,
      operationId,
      insert,
      seed,
      fakeProvider,
      sync,
      machineEvents,
      unattributedTime
    } = await deviceIn(connect);
    // Canceling the operation at 10:45 ended its load there.
    await seed({
      operation: {
        status: "Canceled",
        updatedAt: "2026-10-13T10:45:00.000Z"
      },
      device: {
        currentState: "Running",
        currentStateAt: "2026-10-13T10:00:00.000Z",
        appliedThrough: "2026-10-13T10:00:00.000Z",
        lastEventAt: "2026-10-13T10:00:00.000Z",
        lastSyncedAt: "2026-10-13T11:58:00.000Z"
      }
    });
    await insert("productionEvent", {
      id: id("running"),
      jobOperationId: operationId,
      workCenterId,
      type: "Machine",
      startTime: "2026-10-13T10:00:00.000Z"
    });
    await query(
      `INSERT INTO "workCenterLoad" ("companyId", "workCenterId", "jobOperationId", "loadedAt", "unloadedAt")
       VALUES ($1, $2, $3, $4, $5)`,
      [
        companyId,
        workCenterId,
        operationId,
        "2026-10-13T09:00:00.000Z",
        "2026-10-13T10:45:00.000Z"
      ]
    );
    const { provider } = fakeProvider([]);

    const result = await sync(provider);

    expect(await machineEvents()).toEqual([
      {
        jobOperationId: operationId,
        createdBy: "system",
        employeeId: null,
        startTime: "2026-10-13T10:00:00.000Z",
        endTime: "2026-10-13T10:45:00.000Z"
      }
    ]);
    // The event it ended goes to the caller to post.
    expect(result.endedEventIds).toEqual([id("running")]);
    // The machine still runs with nothing loaded: the rest is unattributed.
    expect(await unattributedTime()).toEqual([
      { startTime: "2026-10-13T10:45:00.000Z", endTime: null }
    ]);
  });

  test("records a run reported after the operator's press as unattributed, up to the press", async ({
    connect
  }) => {
    const {
      id,
      workCenterId,
      operationId,
      insert,
      seed,
      fakeProvider,
      sync,
      machineEvents,
      unattributedTime
    } = await deviceIn(connect);
    // The machine started at 11:00; the operator pressed Start at 11:03,
    // before the provider reported the run.
    await seed({
      workCenter: {
        loadedJobOperationId: operationId,
        loadedAt: "2026-10-13T11:03:00.000Z"
      },
      device: {
        currentState: "Idle",
        currentStateAt: "2026-10-13T09:00:00.000Z",
        appliedThrough: "2026-10-13T09:00:00.000Z",
        lastEventAt: "2026-10-13T09:00:00.000Z",
        lastManualChangeAt: "2026-10-13T11:03:00.000Z",
        lastSyncedAt: "2026-10-13T11:02:00.000Z"
      }
    });
    await insert("productionEvent", {
      id: id("operator"),
      jobOperationId: operationId,
      workCenterId,
      type: "Machine",
      startTime: "2026-10-13T11:03:00.000Z",
      createdBy: "operator"
    });
    const { provider } = fakeProvider([
      {
        externalEventId: "run",
        state: "Running",
        changedAt: "2026-10-13T11:00:00.000Z"
      }
    ]);

    await sync(provider);

    expect(await unattributedTime()).toEqual([
      {
        startTime: "2026-10-13T11:00:00.000Z",
        endTime: "2026-10-13T11:03:00.000Z"
      }
    ]);
    // The operator's event is untouched, and the sensor opens none.
    expect(await machineEvents()).toEqual([
      {
        jobOperationId: operationId,
        createdBy: "operator",
        employeeId: null,
        startTime: "2026-10-13T11:03:00.000Z",
        endTime: null
      }
    ]);
  });

  test("records nothing for a late run that an operator's event already holds", async ({
    connect
  }) => {
    const {
      id,
      workCenterId,
      operationId,
      insert,
      seed,
      fakeProvider,
      sync,
      unattributedTime
    } = await deviceIn(connect);
    // The operator ran Machine time from 10:30 and pressed Pause at 11:03.
    await seed({
      device: {
        currentState: "Idle",
        currentStateAt: "2026-10-13T09:00:00.000Z",
        appliedThrough: "2026-10-13T09:00:00.000Z",
        lastEventAt: "2026-10-13T09:00:00.000Z",
        lastManualChangeAt: "2026-10-13T11:03:00.000Z",
        lastSyncedAt: "2026-10-13T11:02:00.000Z"
      }
    });
    await insert("productionEvent", {
      id: id("operator"),
      jobOperationId: operationId,
      workCenterId,
      type: "Machine",
      startTime: "2026-10-13T10:30:00.000Z",
      endTime: "2026-10-13T11:03:00.000Z",
      createdBy: "operator"
    });
    // The machine stops 30 seconds after the Pause: no time after it.
    const { provider } = fakeProvider([
      {
        externalEventId: "run",
        state: "Running",
        changedAt: "2026-10-13T11:00:00.000Z"
      },
      {
        externalEventId: "stop",
        state: "Idle",
        changedAt: "2026-10-13T11:03:30.000Z"
      }
    ]);

    await sync(provider);

    expect(await unattributedTime()).toEqual([]);
  });

  test("gives a run reported after a press to the operation loaded when it started", async ({
    connect
  }) => {
    const {
      query,
      id,
      companyId,
      workCenterId,
      operationId,
      insert,
      seed,
      fakeProvider,
      sync,
      machineEvents,
      unattributedTime
    } = await deviceIn(connect);
    // X was loaded from 10:00. The machine started at 11:00; at 11:03 the
    // operator pressed Start on Y, which loaded Y, before the provider
    // reported the run.
    await seed({
      workCenter: {
        loadedJobOperationId: operationId,
        loadedAt: "2026-10-13T11:03:00.000Z"
      },
      device: {
        currentState: "Idle",
        currentStateAt: "2026-10-13T09:00:00.000Z",
        appliedThrough: "2026-10-13T09:00:00.000Z",
        lastEventAt: "2026-10-13T09:00:00.000Z",
        lastManualChangeAt: "2026-10-13T11:03:00.000Z",
        lastSyncedAt: "2026-10-13T11:02:00.000Z"
      }
    });
    const earlier = id("op-x");
    await insert("jobOperation", {
      id: earlier,
      jobId: id("job"),
      processId: id("process"),
      status: "In Progress"
    });
    await query(
      `INSERT INTO "workCenterLoad" ("companyId", "workCenterId", "jobOperationId", "loadedAt", "unloadedAt")
       VALUES ($1, $2, $3, $4, $5)`,
      [
        companyId,
        workCenterId,
        earlier,
        "2026-10-13T10:00:00.000Z",
        "2026-10-13T11:03:00.000Z"
      ]
    );
    await insert("productionEvent", {
      id: id("operator"),
      jobOperationId: operationId,
      workCenterId,
      type: "Machine",
      startTime: "2026-10-13T11:03:00.000Z",
      createdBy: "operator"
    });
    const { provider } = fakeProvider([
      {
        externalEventId: "run",
        state: "Running",
        changedAt: "2026-10-13T11:00:00.000Z"
      }
    ]);

    await sync(provider);

    expect(await machineEvents()).toEqual([
      {
        jobOperationId: earlier,
        createdBy: "system",
        employeeId: null,
        startTime: "2026-10-13T11:00:00.000Z",
        endTime: "2026-10-13T11:03:00.000Z"
      },
      {
        jobOperationId: operationId,
        createdBy: "operator",
        employeeId: null,
        startTime: "2026-10-13T11:03:00.000Z",
        endTime: null
      }
    ]);
    expect(await unattributedTime()).toEqual([]);
  });

  test("queues the time a machine runs on after a Pause, up to its stop", async ({
    connect
  }) => {
    const {
      id,
      workCenterId,
      operationId,
      insert,
      seed,
      fakeProvider,
      sync,
      unattributedTime
    } = await deviceIn(connect);
    // The operator ran Machine time from 10:30 and pressed Pause at 11:03;
    // the machine, running since 10:00, stopped at 11:30.
    await seed({
      workCenter: {
        loadedJobOperationId: operationId,
        loadedAt: "2026-10-13T10:30:00.000Z"
      },
      device: {
        currentState: "Running",
        currentStateAt: "2026-10-13T10:00:00.000Z",
        appliedThrough: "2026-10-13T10:00:00.000Z",
        lastEventAt: "2026-10-13T10:00:00.000Z",
        lastManualChangeAt: "2026-10-13T11:03:00.000Z",
        lastSyncedAt: "2026-10-13T11:02:00.000Z"
      }
    });
    await insert("productionEvent", {
      id: id("operator"),
      jobOperationId: operationId,
      workCenterId,
      type: "Machine",
      startTime: "2026-10-13T10:30:00.000Z",
      endTime: "2026-10-13T11:03:00.000Z",
      createdBy: "operator"
    });
    const { provider } = fakeProvider([
      {
        externalEventId: "stop",
        state: "Idle",
        changedAt: "2026-10-13T11:30:00.000Z"
      }
    ]);

    await sync(provider);

    expect(await unattributedTime()).toEqual([
      {
        startTime: "2026-10-13T11:03:00.000Z",
        endTime: "2026-10-13T11:30:00.000Z"
      }
    ]);
  });

  // A job restored from a backup older than the pause history, or loaded with
  // triggers off, can be Paused with no pause recorded: its status decides.
  test("queues the time of a Paused job whose pause was never recorded", async ({
    connect
  }) => {
    const {
      id,
      operationId,
      insert,
      seed,
      fakeProvider,
      sync,
      machineEvents,
      unattributedTime
    } = await deviceIn(connect);
    await seed({
      workCenter: {
        loadedJobOperationId: operationId,
        loadedAt: "2026-10-13T09:00:00.000Z"
      },
      device: {
        currentState: "Running",
        currentStateAt: "2026-10-13T10:00:00.000Z",
        appliedThrough: "2026-10-13T10:00:00.000Z",
        lastEventAt: "2026-10-13T10:00:00.000Z",
        lastSyncedAt: "2026-10-13T11:58:00.000Z"
      }
    });
    await insert("job", {
      id: id("job"),
      jobId: id("J"),
      itemId: id("item"),
      locationId: id("location"),
      unitOfMeasureCode: "EA",
      status: "Paused"
    });

    await sync(fakeProvider([]).provider);

    expect(await machineEvents()).toEqual([]);
    expect(await unattributedTime()).toEqual([
      { startTime: "2026-10-13T10:00:00.000Z", endTime: null }
    ]);
  });

  describe("a job paused and resumed before the sync", () => {
    // The pause at 10:30 ended the sensor's event; the job resumed at 11:00
    // and is Ready again when the sync runs at 12:00.
    async function pausedThenResumed(connect: Connect) {
      const device = await deviceIn(connect);
      const { query, id, companyId, workCenterId, operationId, insert, seed } =
        device;
      await seed({
        workCenter: {
          loadedJobOperationId: operationId,
          loadedAt: "2026-10-13T09:00:00.000Z"
        },
        device: {
          currentState: "Running",
          currentStateAt: "2026-10-13T10:00:00.000Z",
          appliedThrough: "2026-10-13T10:00:00.000Z",
          lastEventAt: "2026-10-13T10:00:00.000Z",
          lastSyncedAt: "2026-10-13T11:58:00.000Z"
        }
      });
      await insert("productionEvent", {
        id: id("swept"),
        jobOperationId: operationId,
        workCenterId,
        type: "Machine",
        startTime: "2026-10-13T10:00:00.000Z",
        endTime: "2026-10-13T10:30:00.000Z"
      });
      await query(
        `INSERT INTO "jobPause" ("companyId", "jobId", "pausedAt", "resumedAt")
         VALUES ($1, $2, $3, $4)`,
        [
          companyId,
          id("job"),
          "2026-10-13T10:30:00.000Z",
          "2026-10-13T11:00:00.000Z"
        ]
      );
      return device;
    }

    const charged = (operationId: string) => [
      {
        jobOperationId: operationId,
        createdBy: "system",
        employeeId: null,
        startTime: "2026-10-13T10:00:00.000Z",
        endTime: "2026-10-13T10:30:00.000Z"
      },
      {
        jobOperationId: operationId,
        createdBy: "system",
        employeeId: null,
        startTime: "2026-10-13T11:00:00.000Z",
        endTime: null
      }
    ];

    test("queues only the minutes the job was paused", async ({ connect }) => {
      const {
        operationId,
        fakeProvider,
        sync,
        machineEvents,
        unattributedTime
      } = await pausedThenResumed(connect);

      await sync(fakeProvider([]).provider);

      expect(await unattributedTime()).toEqual([
        {
          startTime: "2026-10-13T10:30:00.000Z",
          endTime: "2026-10-13T11:00:00.000Z"
        }
      ]);
      expect(await machineEvents()).toEqual(charged(operationId));
    });

    // A resume can commit between the sync's read of the job and its read of
    // the pauses: the job still reads Paused, but its pause is closed. The
    // recorded pause decides.
    test("follows a pause that closed after the job's status was read", async ({
      connect
    }) => {
      const {
        id,
        operationId,
        insert,
        fakeProvider,
        sync,
        machineEvents,
        unattributedTime
      } = await pausedThenResumed(connect);
      await insert("job", {
        id: id("job"),
        jobId: id("J"),
        itemId: id("item"),
        locationId: id("location"),
        unitOfMeasureCode: "EA",
        status: "Paused"
      });

      await sync(fakeProvider([]).provider);

      expect(await unattributedTime()).toEqual([
        {
          startTime: "2026-10-13T10:30:00.000Z",
          endTime: "2026-10-13T11:00:00.000Z"
        }
      ]);
      expect(await machineEvents()).toEqual(charged(operationId));
    });

    test("hands queued time back to the operation where its job resumed", async ({
      connect
    }) => {
      const {
        workCenterId,
        operationId,
        insert,
        fakeProvider,
        sync,
        machineEvents,
        unattributedTime
      } = await pausedThenResumed(connect);
      // A sync during the pause opened the queue row.
      await insert("unattributedMachineTime", {
        workCenterId,
        startTime: "2026-10-13T10:30:00.000Z"
      });

      await sync(fakeProvider([]).provider);

      expect(await unattributedTime()).toEqual([
        {
          startTime: "2026-10-13T10:30:00.000Z",
          endTime: "2026-10-13T11:00:00.000Z"
        }
      ]);
      expect(await machineEvents()).toEqual(charged(operationId));
    });
  });

  test("deletes closed unattributed time shorter than the minimum", async ({
    connect
  }) => {
    const { workCenterId, insert, seed, fakeProvider, sync, unattributedTime } =
      await deviceIn(connect);
    await seed({
      device: {
        currentState: "Idle",
        currentStateAt: "2026-10-13T09:00:00.000Z",
        appliedThrough: "2026-10-13T09:00:00.000Z",
        lastEventAt: "2026-10-13T09:00:00.000Z",
        lastSyncedAt: "2026-10-13T11:58:00.000Z"
      }
    });
    await insert("unattributedMachineTime", {
      workCenterId,
      startTime: "2026-10-13T10:00:00.000Z",
      endTime: "2026-10-13T10:00:20.000Z"
    });
    await insert("unattributedMachineTime", {
      workCenterId,
      startTime: "2026-10-13T10:30:00.000Z",
      endTime: "2026-10-13T10:35:00.000Z"
    });

    await sync(fakeProvider([]).provider);

    expect(await unattributedTime()).toEqual([
      {
        startTime: "2026-10-13T10:30:00.000Z",
        endTime: "2026-10-13T10:35:00.000Z"
      }
    ]);
  });

  test("records the time between two presses no sync saw, and clears the press marker", async ({
    connect
  }) => {
    const {
      query,
      id,
      workCenterId,
      deviceId,
      operationId,
      insert,
      seed,
      fakeProvider,
      sync,
      unattributedTime
    } = await deviceIn(connect);
    // The machine runs from 09:00. The operator paused at 10:00 and started
    // again at 10:10, with no sync between.
    await seed({
      device: {
        currentState: "Running",
        currentStateAt: "2026-10-13T09:00:00.000Z",
        appliedThrough: "2026-10-13T09:00:00.000Z",
        lastEventAt: "2026-10-13T09:00:00.000Z",
        lastManualChangeAt: "2026-10-13T10:10:00.000Z",
        unplannedPressAt: "2026-10-13T10:00:00.000Z",
        lastSyncedAt: "2026-10-13T09:58:00.000Z"
      }
    });
    await insert("productionEvent", {
      id: id("first"),
      jobOperationId: operationId,
      workCenterId,
      type: "Machine",
      startTime: "2026-10-13T09:30:00.000Z",
      endTime: "2026-10-13T10:00:00.000Z",
      createdBy: "operator"
    });
    await insert("productionEvent", {
      id: id("second"),
      jobOperationId: operationId,
      workCenterId,
      type: "Machine",
      startTime: "2026-10-13T10:10:00.000Z",
      createdBy: "operator"
    });

    await sync(fakeProvider([]).provider);

    expect(await unattributedTime()).toEqual([
      {
        startTime: "2026-10-13T10:00:00.000Z",
        endTime: "2026-10-13T10:10:00.000Z"
      }
    ]);
    const marker = await query(
      `SELECT "unplannedPressAt" FROM "workCenterDevice" WHERE "id" = $1`,
      [deviceId]
    );
    expect(marker.rows[0]?.unplannedPressAt).toBeNull();
  });
});

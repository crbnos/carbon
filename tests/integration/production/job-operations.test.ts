// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What
// the job and schedule board operations write, and refuse, read back from the
// rows, and whether the scheduler is told.

import { Permissions } from "@carbon/database/access";
import { lockMachinePress } from "@carbon/database/machine-time";
import { clientRefusing, keyCaller } from "@tests/helpers/callers";
import {
  type Company,
  createEmployee,
  createJob,
  USER,
  createWorkCenter,
  seed,
  seedBatch
} from "@tests/helpers/company";
import {
  receivedEvents,
  refusingEvents
} from "@tests/helpers/inngest-receiver";
import { mesFloor } from "@tests/helpers/mes-floor";
import { createActiveBatch } from "@tests/helpers/operation-batch";
import {
  backendPid,
  waitUntilAnyBlockedBy
} from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { unreachable } from "@tests/helpers/test-context";
import { sql } from "kysely";
import { describe } from "vitest";
import * as production from "~/modules/production/production.server";

const JOBS = { "production.jobs": "all" } as const;
const PRIORITIES = { "production.priorities": ["view", "update"] } as const;

type JobStatus =
  | "Draft"
  | "Planned"
  | "Ready"
  | "In Progress"
  | "Paused"
  | "Completed"
  | "Cancelled";
type JobRow = {
  status?: JobStatus;
  deadlineType?: "ASAP" | "Hard Deadline" | "Soft Deadline" | "No Deadline";
  dueDate?: string | null;
  fixedAssetClassId?: string;
};

async function job(company: Company, row: JobRow = {}, key = "1") {
  const made = await createJob(company, key, 4);
  if (Object.keys(row).length > 0) {
    await seedBatch(company, (trx) =>
      trx.updateTable("job").set(row).where("id", "=", made.jobId).execute()
    );
  }
  return made;
}

const jobOf = (company: Company, id: string) =>
  company.db
    .selectFrom("job")
    .select([
      "status",
      "dueDate",
      "deadlineType",
      "priority",
      "quantityComplete"
    ])
    .where("id", "=", id)
    .executeTakeFirstOrThrow();

const operationOf = (company: Company, id: string) =>
  company.db
    .selectFrom("jobOperation")
    .select(["workCenterId", "priority", "dueDate", "manuallyScheduled"])
    .where("id", "=", id)
    .executeTakeFirstOrThrow();

const scheduleNotices = async (company: Company) =>
  receivedEvents({ companyId: company.companyId }).filter(
    ({ name }) => name === "carbon/schedule.inputs.changed"
  ).length;

describe("pausing and reopening a job", () => {
  // A pause also reports the timers it stopped: none on a fresh job.
  const NOTHING_STOPPED = { stoppedTimers: 0, warning: null };
  for (const [operation, from, to, stopped] of [
    ["pauseJob", "Ready", "Paused", NOTHING_STOPPED],
    ["pauseJob", "In Progress", "Paused", NOTHING_STOPPED],
    ["resumeJob", "Paused", "Ready", {}],
    ["reopenJob", "Cancelled", "Draft", {}],
    ["reopenJob", "Completed", "In Progress", {}]
  ] as const) {
    test(`${operation} moves a ${from} job to ${to}`, async ({
      as,
      company
    }) => {
      const { jobId } = await job(company, { status: from });

      const result = await production[operation](as.employee(JOBS), { jobId });

      expect(result).toBeOk({ jobId, status: to, ...stopped });
      expect((await jobOf(company, jobId)).status).toBe(to);
    });
  }

  // A pause is a hold: no time runs on the job while it is Paused. A batch's
  // shared timer covers other jobs too, so it keeps running.
  test("pausing a job stops the timers running on its operations, and leaves a batch's shared timer running", async ({
    as,
    company
  }) => {
    const { batchId, first, second, workCenterId } =
      await createActiveBatch(company);
    // One open timer per operation, type and operator (a unique index). A
    // shop-floor timer runs on a work center, which its cost posting needs.
    const timer = (
      jobOperationId: string,
      row: {
        type?: "Setup" | "Labor";
        jobOperationBatchId?: string;
        endTime?: string;
      } = {}
    ) => ({
      jobOperationId,
      type: "Labor" as const,
      workCenterId,
      startTime: "2026-12-08T08:00:00.000Z",
      employeeId: USER,
      companyId: company.companyId,
      createdBy: USER,
      ...row
    });
    const [own, shared, otherJob, ended] = await seed(company, (trx) =>
      trx
        .insertInto("productionEvent")
        .values([
          timer(first.operationId),
          timer(first.operationId, {
            type: "Setup",
            jobOperationBatchId: batchId
          }),
          timer(second.operationId),
          timer(first.operationId, { endTime: "2026-12-08T09:00:00.000Z" })
        ])
        .returning("id")
        .execute()
    );

    const result = await production.pauseJob(as.employee(JOBS), {
      jobId: first.jobId,
      stopRunningTimers: true
    });

    expect(result).toBeOk({
      jobId: first.jobId,
      status: "Paused",
      stoppedTimers: 1,
      warning: null
    });
    const stillRunning = await company.db
      .selectFrom("productionEvent")
      .select("id")
      .where("id", "in", [own.id, shared.id, otherJob.id, ended.id])
      .where("endTime", "is", null)
      .execute();
    expect(stillRunning.map((row) => row.id).toSorted()).toEqual(
      [shared.id, otherJob.id].toSorted()
    );
    const keptItsEnd = await company.db
      .selectFrom("productionEvent")
      .select("id")
      .where("id", "=", ended.id)
      .where("endTime", "=", "2026-12-08T09:00:00.000Z")
      .execute();
    expect(keptItsEnd).toEqual([{ id: ended.id }]);
  });

  // The pause and the stop are one change, at one instant: a timer it stops
  // ends exactly where the pause began, so no sliver between the two is left
  // for the sensor sync to give to the job.
  test("pausing a job stops its timers where the pause began", async ({
    as,
    company
  }) => {
    const { jobId, operationId } = await job(company, {
      status: "In Progress"
    });
    const workCenterId = await createWorkCenter(company);
    const [running] = await seed(company, (trx) =>
      trx
        .insertInto("productionEvent")
        .values({
          jobOperationId: operationId,
          type: "Labor",
          workCenterId,
          startTime: "2026-12-08T08:00:00.000Z",
          employeeId: USER,
          companyId: company.companyId,
          createdBy: USER
        })
        .returning("id")
        .execute()
    );

    await production.pauseJob(as.employee(JOBS), {
      jobId,
      stopRunningTimers: true
    });

    const { rows } = await sql<{ endsAtPause: boolean }>`
      SELECT pe."endTime" = jp."pausedAt" AS "endsAtPause"
      FROM "productionEvent" pe, "jobPause" jp
      WHERE pe."id" = ${running.id} AND jp."jobId" = ${jobId}
        AND jp."resumedAt" IS NULL
    `.execute(company.db);
    expect(rows).toEqual([{ endsAtPause: true }]);
  });

  // A Start that waited on the job's row lock behind the pause can begin
  // after the pause's stamp: its timer stops, but never before it started,
  // and having no time it has no cost to post.
  test("a timer that started after the pause began ends at its own start, with nothing to post", async ({
    as,
    company
  }) => {
    const { jobId, operationId } = await job(company, {
      status: "In Progress"
    });
    const workCenterId = await createWorkCenter(company);
    const later = "2099-01-01T08:00:00.000Z";
    const [running] = await seed(company, (trx) =>
      trx
        .insertInto("productionEvent")
        .values({
          jobOperationId: operationId,
          type: "Labor",
          workCenterId,
          startTime: later,
          employeeId: USER,
          companyId: company.companyId,
          createdBy: USER
        })
        .returning("id")
        .execute()
    );

    const result = await production.pauseJob(as.employee(JOBS), {
      jobId,
      stopRunningTimers: true
    });

    expect(result.unwrap()).toMatchObject({ stoppedTimers: 1, warning: null });
    const ended = await company.db
      .selectFrom("productionEvent")
      .select("id")
      .where("id", "=", running.id)
      .where("endTime", "=", later)
      .execute();
    expect(ended).toEqual([{ id: running.id }]);
  });

  // A sensor sync holds the machine press lock while it records. The pause
  // waits for it, so the time it recorded on the job is stopped too.
  test("a pause waits for a sensor sync in flight and stops the time it recorded", async ({
    as,
    company,
    connect
  }) => {
    const { jobId, operationId } = await job(company, {
      status: "In Progress"
    });
    const workCenterId = await createWorkCenter(company);
    await seed(company, (trx) =>
      trx
        .insertInto("workCenterLoad")
        .values({
          companyId: company.companyId,
          workCenterId,
          jobOperationId: operationId,
          loadedAt: "2026-12-08T07:00:00.000Z"
        })
        .execute()
    );
    const [holder, monitor] = await Promise.all([connect(), connect()]);
    let pausing: ReturnType<typeof production.pauseJob> | undefined;
    let recorded = "";

    await holder.transaction().execute(async (trx) => {
      await lockMachinePress(trx, {
        workCenterId,
        companyId: company.companyId
      });
      let settled = false;
      pausing = production
        .pauseJob(as.employee(JOBS), { jobId, stopRunningTimers: true })
        .finally(() => {
          settled = true;
        });
      await waitUntilAnyBlockedBy(
        monitor,
        await backendPid(trx),
        () => settled
      );
      // The sync's open sensor time, committed while the pause waits.
      const event = await trx
        .insertInto("productionEvent")
        .values({
          jobOperationId: operationId,
          type: "Machine",
          workCenterId,
          startTime: "2026-12-08T08:00:00.000Z",
          companyId: company.companyId,
          createdBy: "system"
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      recorded = event.id;
    });

    expect((await pausing)?.unwrap()).toMatchObject({ stoppedTimers: 1 });
    const stillRunning = await company.db
      .selectFrom("productionEvent")
      .select("id")
      .where("id", "=", recorded)
      .where("endTime", "is", null)
      .execute();
    expect(stillRunning).toEqual([]);
  });

  // The confirmation is decided under the job's lock: a timer that starts
  // while an unconfirmed pause waits is named, never stopped unasked.
  test("an unconfirmed pause that waited for a Start names the timer it started, and changes nothing", async ({
    as,
    company,
    connect
  }) => {
    const { jobId, operationId } = await job(company, {
      status: "In Progress"
    });
    const workCenterId = await createWorkCenter(company);
    const [holder, monitor] = await Promise.all([connect(), connect()]);
    let pausing: ReturnType<typeof production.pauseJob> | undefined;
    let started = "";

    await holder.transaction().execute(async (trx) => {
      // A Start's job lock (`lockOperationJobs`), not yet committed.
      await trx
        .selectFrom("job")
        .select("id")
        .where("id", "=", jobId)
        .where("companyId", "=", company.companyId)
        .forNoKeyUpdate()
        .execute();
      let settled = false;
      pausing = production
        .pauseJob(as.employee(JOBS), { jobId })
        .finally(() => {
          settled = true;
        });
      await waitUntilAnyBlockedBy(
        monitor,
        await backendPid(trx),
        () => settled
      );
      const event = await trx
        .insertInto("productionEvent")
        .values({
          jobOperationId: operationId,
          type: "Labor",
          workCenterId,
          startTime: "2026-12-08T08:00:00.000Z",
          employeeId: USER,
          companyId: company.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      started = event.id;
    });

    expect(await pausing).toBeRefused({ category: "conflict" });
    expect((await jobOf(company, jobId)).status).toBe("In Progress");
    const running = await company.db
      .selectFrom("productionEvent")
      .select("id")
      .where("id", "=", started)
      .where("endTime", "is", null)
      .execute();
    expect(running).toEqual([{ id: started }]);
  });

  // A pause takes the machine press locks before it changes anything: while
  // it waits for a sensor sync the job is not paused yet, and a timer its
  // operator ends meanwhile ends before the pause, never after it.
  test("a pause waiting for a sensor sync leaves the job unpaused, and a timer ended meanwhile ends before the pause", async ({
    as,
    company,
    connect
  }) => {
    const { jobId, operationId } = await job(company, {
      status: "In Progress"
    });
    const workCenterId = await createWorkCenter(company);
    const [labor] = await seed(company, async (trx) => {
      await trx
        .insertInto("workCenterLoad")
        .values({
          companyId: company.companyId,
          workCenterId,
          jobOperationId: operationId,
          loadedAt: "2026-12-08T07:00:00.000Z"
        })
        .execute();
      return trx
        .insertInto("productionEvent")
        .values({
          jobOperationId: operationId,
          type: "Labor",
          workCenterId,
          startTime: "2026-12-08T08:00:00.000Z",
          employeeId: USER,
          companyId: company.companyId,
          createdBy: USER
        })
        .returning("id")
        .execute();
    });
    // The pause holds the company's connection while it waits, so the reads
    // and the operator's End meanwhile use their own.
    const [holder, monitor, operator] = await Promise.all([
      connect(),
      connect(),
      connect()
    ]);
    let pausing: ReturnType<typeof production.pauseJob> | undefined;

    await holder.transaction().execute(async (trx) => {
      await lockMachinePress(trx, {
        workCenterId,
        companyId: company.companyId
      });
      let settled = false;
      pausing = production
        .pauseJob(as.employee(JOBS), { jobId, stopRunningTimers: true })
        .finally(() => {
          settled = true;
        });
      await waitUntilAnyBlockedBy(
        monitor,
        await backendPid(trx),
        () => settled
      );
      expect(await jobOf({ ...company, db: monitor }, jobId)).toMatchObject({
        status: "In Progress"
      });
      const ended = await production.endOperationTimer(
        as.employee(JOBS, { pg: operator }),
        { productionEventId: labor.id }
      );
      expect(ended).toBeOk();
    });

    expect((await pausing)?.unwrap()).toMatchObject({
      status: "Paused",
      stoppedTimers: 0
    });
    const { rows } = await sql<{ beforePause: boolean }>`
      SELECT pe."endTime" <= jp."pausedAt" AS "beforePause"
      FROM "productionEvent" pe, "jobPause" jp
      WHERE pe."id" = ${labor.id} AND jp."jobId" = ${jobId}
        AND jp."resumedAt" IS NULL
    `.execute(company.db);
    expect(rows).toEqual([{ beforePause: true }]);
  });

  // Every writer that marks an operation Done locks its job first, as a Start
  // does, so the two wait for each other in turn instead of deadlocking.
  test("marking an operation Done in the ERP waits for a Start that holds its job", async ({
    as,
    company,
    connect
  }) => {
    const { jobId, operationId } = await job(company, {
      status: "In Progress"
    });
    const workCenterId = await createWorkCenter(company);
    const [holder, monitor] = await Promise.all([connect(), connect()]);
    let done: ReturnType<typeof production.setJobOperationStatus> | undefined;

    await holder.transaction().execute(async (trx) => {
      // A Start's job lock (`lockOperationJobs`), not yet committed.
      await trx
        .selectFrom("job")
        .select("id")
        .where("id", "=", jobId)
        .where("companyId", "=", company.companyId)
        .forNoKeyUpdate()
        .execute();
      let settled = false;
      done = production
        .setJobOperationStatus(as.employee(JOBS), {
          id: operationId,
          status: "Done"
        })
        .finally(() => {
          settled = true;
        });
      await waitUntilAnyBlockedBy(
        monitor,
        await backendPid(trx),
        () => settled
      );
      // The Start's timer: its insert moves the operation In Progress.
      await trx
        .insertInto("productionEvent")
        .values({
          jobOperationId: operationId,
          type: "Labor",
          workCenterId,
          startTime: "2026-12-08T08:00:00.000Z",
          employeeId: USER,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });

    expect(await done).toBeOk();
    const operation = await company.db
      .selectFrom("jobOperation")
      .select("status")
      .where("id", "=", operationId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    expect(operation).toEqual({ status: "Done" });
  });

  // Stopping someone's timer is confirmed first, from the API as on the screen.
  test("pausing a job with a running timer, unconfirmed, names the timer and changes nothing", async ({
    as,
    company
  }) => {
    const { jobId, operationId } = await job(company, {
      status: "In Progress"
    });
    const workCenterId = await createWorkCenter(company);
    const [running] = await seed(company, (trx) =>
      trx
        .insertInto("productionEvent")
        .values({
          jobOperationId: operationId,
          type: "Labor",
          workCenterId,
          startTime: "2026-12-08T08:00:00.000Z",
          employeeId: USER,
          companyId: company.companyId,
          createdBy: USER
        })
        .returning("id")
        .execute()
    );

    const result = await production.pauseJob(as.employee(JOBS), { jobId });

    // A conflict, not a rule: the page tells it apart from a status refusal.
    expect(result).toBeRefused({
      category: "conflict",
      message: expect.stringContaining("stopRunningTimers")
    });
    expect((await jobOf(company, jobId)).status).toBe("In Progress");
    const stillRunning = await company.db
      .selectFrom("productionEvent")
      .select("id")
      .where("id", "=", running.id)
      .where("endTime", "is", null)
      .execute();
    expect(stillRunning).toEqual([{ id: running.id }]);
  });

  // A pause that can never happen is refused for that, not asked to confirm.
  test("a pause of a job that cannot be paused is refused for its status, even with a running timer", async ({
    as,
    company
  }) => {
    const { jobId, operationId } = await job(company, { status: "Draft" });
    const workCenterId = await createWorkCenter(company);
    await seed(company, (trx) =>
      trx
        .insertInto("productionEvent")
        .values({
          jobOperationId: operationId,
          type: "Labor",
          workCenterId,
          startTime: "2026-12-08T08:00:00.000Z",
          employeeId: USER,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );

    const result = await production.pauseJob(as.employee(JOBS), { jobId });

    expect(result).toBeRefused({
      message: "Only a Ready or In Progress job can be paused"
    });
  });

  // A paused job is on hold in the office too: the pause saved the time logged
  // so far, and no time is added or changed until the job is resumed.
  test("on a paused job, a time entry can be neither added, changed nor deleted", async ({
    as,
    company
  }) => {
    const { operationId } = await job(company, { status: "Paused" });
    const other = await job(company, { status: "In Progress" }, "2");
    const workCenterId = await createWorkCenter(company);
    const entry = {
      jobOperationId: operationId,
      type: "Labor" as const,
      workCenterId,
      employeeId: await createEmployee(company),
      startTime: "2026-12-08T08:00:00.000Z",
      endTime: "2026-12-08T09:00:00.000Z"
    };
    const [saved] = await seed(company, (trx) =>
      trx
        .insertInto("productionEvent")
        .values({ ...entry, companyId: company.companyId, createdBy: USER })
        .returning("id")
        .execute()
    );

    const refusals = [
      await production.createProductionEvent(as.employee(JOBS), {
        ...entry,
        endTime: undefined
      }),
      await production.createProductionEvent(as.employee(JOBS), entry),
      await production.updateProductionEvent(as.employee(JOBS), {
        ...entry,
        id: saved.id,
        endTime: "2026-12-08T10:00:00.000Z"
      }),
      await production.updateProductionEvent(as.employee(JOBS), {
        ...entry,
        id: saved.id,
        jobOperationId: other.operationId
      }),
      await production.deleteProductionEvent(as.employee(JOBS), {
        productionEventId: saved.id
      })
    ];

    expect(
      refusals.map((result) => (result.isErr() ? result.error.category : null))
    ).toEqual(["rule", "rule", "rule", "rule", "rule"]);
    const entries = await company.db
      .selectFrom("productionEvent")
      .select(["id", "jobOperationId"])
      .where("jobOperationId", "in", [operationId, other.operationId])
      .where("endTime", "=", "2026-12-08T09:00:00.000Z")
      .execute();
    expect(entries).toEqual([{ id: saved.id, jobOperationId: operationId }]);
    const anyOther = await company.db
      .selectFrom("productionEvent")
      .select("id")
      .where("jobOperationId", "in", [operationId, other.operationId])
      .where("id", "!=", saved.id)
      .execute();
    expect(anyOther).toEqual([]);
  });

  // Stopping a running timer is never blocked: on a paused job the office can
  // still close one the pause left running, but change nothing else about it.
  test("on a paused job, a running timer can be closed, and closing it changes nothing else", async ({
    as,
    company
  }) => {
    const { operationId } = await job(company, { status: "Paused" });
    const workCenterId = await createWorkCenter(company);
    const running = {
      jobOperationId: operationId,
      type: "Labor" as const,
      workCenterId,
      employeeId: USER,
      startTime: "2026-12-08T08:00:00.000Z"
    };
    const [open] = await seed(company, (trx) =>
      trx
        .insertInto("productionEvent")
        .values({ ...running, companyId: company.companyId, createdBy: USER })
        .returning("id")
        .execute()
    );

    const movedStart = await production.updateProductionEvent(
      as.employee(JOBS),
      {
        ...running,
        id: open.id,
        startTime: "2026-12-08T07:00:00.000Z",
        endTime: "2026-12-08T09:00:00.000Z"
      }
    );
    const changedNote = await production.updateProductionEvent(
      as.employee(JOBS),
      {
        ...running,
        id: open.id,
        endTime: "2026-12-08T09:00:00.000Z",
        notes: "Changed while closing"
      }
    );
    const closed = await production.updateProductionEvent(as.employee(JOBS), {
      ...running,
      id: open.id,
      endTime: "2026-12-08T09:00:00.000Z"
    });

    expect(movedStart).toBeRefused({ category: "rule" });
    expect(changedNote).toBeRefused({ category: "rule" });
    expect(closed).toBeOk();
    const stored = await company.db
      .selectFrom("productionEvent")
      .select(["id", "notes"])
      .where("id", "=", open.id)
      .where("startTime", "=", "2026-12-08T08:00:00.000Z")
      .where("endTime", "=", "2026-12-08T09:00:00.000Z")
      .execute();
    expect(stored).toEqual([{ id: open.id, notes: null }]);
  });

  // A timer that ends while the close waits keeps its own end: the close sees
  // the event changed under its lock, and writes nothing.
  test("on a paused job, closing a timer that ends at the same moment keeps the timer's own end", async ({
    as,
    company,
    connect
  }) => {
    const { operationId } = await job(company, { status: "Paused" });
    const running = {
      jobOperationId: operationId,
      type: "Labor" as const,
      employeeId: USER,
      startTime: "2026-12-08T08:00:00.000Z"
    };
    const [open] = await seed(company, (trx) =>
      trx
        .insertInto("productionEvent")
        .values({ ...running, companyId: company.companyId, createdBy: USER })
        .returning("id")
        .execute()
    );
    const [holder, monitor] = await Promise.all([connect(), connect()]);
    let closing:
      | ReturnType<typeof production.updateProductionEvent>
      | undefined;

    await holder.transaction().execute(async (trx) => {
      // The operator's End, not yet committed.
      await trx
        .updateTable("productionEvent")
        .set({ endTime: "2026-12-08T08:30:00.000Z" })
        .where("id", "=", open.id)
        .where("companyId", "=", company.companyId)
        .execute();
      let settled = false;
      closing = production
        .updateProductionEvent(as.employee(JOBS), {
          ...running,
          id: open.id,
          endTime: "2026-12-08T09:00:00.000Z"
        })
        .finally(() => {
          settled = true;
        });
      await waitUntilAnyBlockedBy(
        monitor,
        await backendPid(trx),
        () => settled
      );
    });

    expect(await closing).toBeRefused({ category: "conflict" });
    const stored = await company.db
      .selectFrom("productionEvent")
      .select("id")
      .where("id", "=", open.id)
      .where("endTime", "=", "2026-12-08T08:30:00.000Z")
      .execute();
    expect(stored).toEqual([{ id: open.id }]);
  });

  // A pause that commits between an entry's checks and its write: the write
  // waits on the job's row and reads Paused, so no time runs on the paused job.
  for (const type of ["Labor", "Machine"] as const) {
    test(`a running ${type} entry that read the job before a pause committed is refused`, async ({
      as,
      company,
      connect
    }) => {
      const { jobId, operationId } = await job(company, { status: "Ready" });
      const workCenterId = await createWorkCenter(company);
      const employeeId = await createEmployee(company);
      const [holder, monitor] = await Promise.all([connect(), connect()]);
      let entry:
        | ReturnType<typeof production.createProductionEvent>
        | undefined;

      await holder.transaction().execute(async (trx) => {
        // The pause's status write, not yet committed.
        await trx
          .updateTable("job")
          .set({ status: "Paused" })
          .where("id", "=", jobId)
          .where("companyId", "=", company.companyId)
          .execute();
        let settled = false;
        entry = production
          .createProductionEvent(as.employee(JOBS), {
            jobOperationId: operationId,
            type,
            workCenterId,
            employeeId,
            startTime: "2026-12-08T08:00:00.000Z"
          })
          .finally(() => {
            settled = true;
          });
        await waitUntilAnyBlockedBy(
          monitor,
          await backendPid(trx),
          () => settled
        );
      });

      expect(await entry).toBeRefused({
        category: "rule",
        message:
          "This job is paused. No time can be logged on it until it's resumed."
      });
      const entries = await company.db
        .selectFrom("productionEvent")
        .select("id")
        .where("jobOperationId", "=", operationId)
        .where("companyId", "=", company.companyId)
        .execute();
      expect(entries).toEqual([]);
    });
  }

  // An edit names the entry it changes: without one it is refused, never
  // taken for a new entry.
  test("an edit with an empty id is refused and adds no time entry", async ({
    as,
    company
  }) => {
    const { operationId } = await job(company, { status: "In Progress" });
    const workCenterId = await createWorkCenter(company);

    const result = await production.updateProductionEvent(as.employee(JOBS), {
      id: "",
      jobOperationId: operationId,
      type: "Labor",
      workCenterId,
      employeeId: USER,
      startTime: "2026-12-08T08:00:00.000Z",
      endTime: "2026-12-08T09:00:00.000Z"
    });

    expect(result).toBeRefused({ category: "validation" });
    const entries = await company.db
      .selectFrom("productionEvent")
      .select("id")
      .where("jobOperationId", "=", operationId)
      .where("companyId", "=", company.companyId)
      .execute();
    expect(entries).toEqual([]);
  });

  // MES Finish locks the job, then its Done closes the operation's running
  // timers. An office edit takes the job before the timer too, so the two
  // wait for each other in turn instead of deadlocking, and the edit made of
  // the running entry never reopens the time Finish closed.
  for (const type of ["Labor", "Machine"] as const) {
    test(`an office edit of a running ${type} entry waits for a Finish that holds its job, and leaves the time it closed`, async ({
      as,
      company,
      connect
    }) => {
      const { jobId, operationId } = await job(company, {
        status: "In Progress"
      });
      const workCenterId = await createWorkCenter(company);
      const running = {
        jobOperationId: operationId,
        type,
        workCenterId,
        employeeId: USER,
        startTime: "2026-12-08T08:00:00.000Z"
      };
      const [open] = await seed(company, (trx) =>
        trx
          .insertInto("productionEvent")
          .values({ ...running, companyId: company.companyId, createdBy: USER })
          .returning("id")
          .execute()
      );
      const [holder, monitor] = await Promise.all([connect(), connect()]);
      let editing:
        | ReturnType<typeof production.updateProductionEvent>
        | undefined;

      await holder.transaction().execute(async (trx) => {
        // Finish's job lock, not yet committed.
        await trx
          .selectFrom("job")
          .select("id")
          .where("id", "=", jobId)
          .where("companyId", "=", company.companyId)
          .forUpdate()
          .execute();
        let settled = false;
        editing = production
          .updateProductionEvent(as.employee(JOBS), {
            ...running,
            id: open.id,
            notes: "Checked"
          })
          .finally(() => {
            settled = true;
          });
        await waitUntilAnyBlockedBy(
          monitor,
          await backendPid(trx),
          () => settled
        );
        // Its Done closing the timer.
        await trx
          .updateTable("productionEvent")
          .set({ endTime: "2026-12-08T09:00:00.000Z" })
          .where("id", "=", open.id)
          .where("companyId", "=", company.companyId)
          .execute();
      });

      expect(await editing).toBeRefused({ category: "conflict" });
      const closed = await company.db
        .selectFrom("productionEvent")
        .select("id")
        .where("id", "=", open.id)
        .where("endTime", "=", "2026-12-08T09:00:00.000Z")
        .where("notes", "is", null)
        .execute();
      expect(closed).toEqual([{ id: open.id }]);
    });
  }

  // An edit checks the pause of the job its entry was on when it read it: an
  // entry moved to another operation while the edit waited is not written.
  test("an office edit of an entry moved to another operation while it waited is refused", async ({
    as,
    company,
    connect
  }) => {
    const { jobId, operationId } = await job(company, {
      status: "In Progress"
    });
    const other = await job(company, { status: "In Progress" }, "2");
    const workCenterId = await createWorkCenter(company);
    const entry = {
      jobOperationId: operationId,
      type: "Labor" as const,
      workCenterId,
      employeeId: USER,
      startTime: "2026-12-08T08:00:00.000Z",
      endTime: "2026-12-08T09:00:00.000Z"
    };
    const [stored] = await seed(company, (trx) =>
      trx
        .insertInto("productionEvent")
        .values({ ...entry, companyId: company.companyId, createdBy: USER })
        .returning("id")
        .execute()
    );
    const [holder, monitor] = await Promise.all([connect(), connect()]);
    let editing:
      | ReturnType<typeof production.updateProductionEvent>
      | undefined;

    await holder.transaction().execute(async (trx) => {
      await trx
        .selectFrom("job")
        .select("id")
        .where("id", "=", jobId)
        .where("companyId", "=", company.companyId)
        .forUpdate()
        .execute();
      let settled = false;
      editing = production
        .updateProductionEvent(as.employee(JOBS), {
          ...entry,
          id: stored.id,
          notes: "Checked"
        })
        .finally(() => {
          settled = true;
        });
      await waitUntilAnyBlockedBy(
        monitor,
        await backendPid(trx),
        () => settled
      );
      await trx
        .updateTable("productionEvent")
        .set({ jobOperationId: other.operationId })
        .where("id", "=", stored.id)
        .where("companyId", "=", company.companyId)
        .execute();
    });

    expect(await editing).toBeRefused({ category: "conflict" });
    const moved = await company.db
      .selectFrom("productionEvent")
      .select("jobOperationId")
      .where("id", "=", stored.id)
      .executeTakeFirstOrThrow();
    expect(moved).toEqual({ jobOperationId: other.operationId });
  });

  for (const [operation, status] of [
    ["pauseJob", "Draft"],
    ["resumeJob", "Draft"],
    ["reopenJob", "In Progress"]
  ] as const) {
    test(`${operation} refuses a ${status} job`, async ({ as, company }) => {
      const { jobId } = await job(company, { status });

      const result = await production[operation](as.employee(JOBS), { jobId });

      expect(result).toBeRefused({ category: "rule" });
      expect((await jobOf(company, jobId)).status).toBe(status);
    });
  }

  for (const [operation, status] of [
    ["pauseJob", "Ready"],
    ["resumeJob", "Paused"],
    ["reopenJob", "Cancelled"]
  ] as const) {
    test(`${operation} does not find another company's job`, async ({
      as,
      otherCompany
    }) => {
      const { jobId } = await job(otherCompany, { status });

      const result = await production[operation](as.employee(JOBS), { jobId });

      expect(result).toBeRefused({ category: "notFound" });
      expect((await jobOf(otherCompany, jobId)).status).toBe(status);
    });
  }

  test("a status that changes after it is read is a conflict, not overwritten", async ({
    as,
    company
  }) => {
    const { jobId } = await job(company, { status: "Paused" });
    const caller = clientRefusing(async ({ method, path }) => {
      if (method === "PATCH" && path === "job") {
        await company.db
          .updateTable("job")
          .set({ status: "Cancelled" })
          .where("id", "=", jobId)
          .execute();
      }
      return false;
    });

    const result = await production.resumeJob(as.employee(JOBS, { caller }), {
      jobId
    });

    expect(result).toBeRefused({ category: "conflict" });
    expect((await jobOf(company, jobId)).status).toBe("Cancelled");
  });

  test("resuming is refused while manufacturing is blocked", async ({
    as,
    company
  }) => {
    const { jobId } = await job(company, { status: "Paused" });
    await seedBatch(company, (trx) =>
      trx
        .updateTable("itemReplenishment")
        .set({ manufacturingBlocked: true })
        .where("itemId", "=", company.assemblyId)
        .execute()
    );

    const result = await production.resumeJob(as.employee(JOBS), { jobId });

    expect(result).toBeRefused({ category: "rule" });
    expect((await jobOf(company, jobId)).status).toBe("Paused");
  });

  // Only a serialized item completes to a fixed asset.
  test("resuming is refused for a Make to Asset job whose item cannot become the asset", async ({
    as,
    company
  }) => {
    const { jobId } = await job(company);
    const fixedAssetClassId = `${company.prefix}-class`;
    await seedBatch(company, async (trx) => {
      await trx
        .insertInto("fixedAssetClass")
        .values({
          id: fixedAssetClassId,
          name: "Machines",
          assetAccountId: company.account("filler"),
          accumulatedDepreciationAccountId: company.account("filler"),
          depreciationExpenseAccountId: company.account("filler"),
          writeOffAccountId: company.account("filler"),
          writeDownAccountId: company.account("filler"),
          lossOnDisposalAccountId: company.account("filler"),
          gainOnDisposalAccountId: company.account("filler"),
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .updateTable("job")
        .set({ status: "Paused", fixedAssetClassId })
        .where("id", "=", jobId)
        .execute();
    });

    const result = await production.resumeJob(as.employee(JOBS), { jobId });

    expect(result).toBeRefused({ category: "rule" });
    expect((await jobOf(company, jobId)).status).toBe("Paused");
  });
});

describe("an office time entry", () => {
  // The database's single-column foreign keys accept another company's work
  // center and anyone's user id. An employee who has left still counts, so
  // their time can be entered after the fact.
  test("is refused for another company's work center or someone not its employee, and takes time for an employee who has left", async ({
    as,
    company,
    otherCompany
  }) => {
    const { operationId } = await job(company, { status: "In Progress" });
    const workCenterId = await createWorkCenter(company);
    const foreignWorkCenterId = await createWorkCenter(otherCompany);
    const former = await createEmployee(company, { active: false });
    const entry = {
      jobOperationId: operationId,
      type: "Labor" as const,
      workCenterId,
      startTime: "2026-12-08T08:00:00.000Z",
      endTime: "2026-12-08T09:00:00.000Z"
    };

    const refusals = [
      await production.createProductionEvent(as.employee(JOBS), {
        ...entry,
        workCenterId: foreignWorkCenterId
      }),
      await production.createProductionEvent(as.employee(JOBS), {
        ...entry,
        employeeId: USER
      })
    ];
    const backfilled = await production.createProductionEvent(
      as.employee(JOBS),
      { ...entry, employeeId: former }
    );
    expect(backfilled).toBeOk();
    const moved = await production.updateProductionEvent(as.employee(JOBS), {
      ...entry,
      id: backfilled.unwrap().id,
      employeeId: former,
      workCenterId: foreignWorkCenterId
    });

    expect(
      refusals.map((result) => (result.isErr() ? result.error.category : null))
    ).toEqual(["notFound", "rule"]);
    expect(moved).toBeRefused({ category: "notFound" });
    const entries = await company.db
      .selectFrom("productionEvent")
      .select(["employeeId", "workCenterId"])
      .where("jobOperationId", "=", operationId)
      .where("companyId", "=", company.companyId)
      .execute();
    expect(entries).toEqual([{ employeeId: former, workCenterId }]);
  });
});

describe("completing a job", () => {
  const complete = (
    ctx: Parameters<typeof production.completeJob>[0],
    jobId: string
  ) => production.completeJob(ctx, { jobId, quantityComplete: 4 });

  test("is refused for another company's job, as a rule", async ({
    as,
    otherCompany
  }) => {
    const { jobId } = await job(otherCompany, { status: "In Progress" });

    const result = await complete(as.employee(JOBS), jobId);

    expect(result).toBeRefused({ category: "rule" });
    expect(await jobOf(otherCompany, jobId)).toMatchObject({
      status: "In Progress",
      quantityComplete: 0
    });
  });

  test("is kept when returning its picked material fails, and says so", async ({
    as,
    company
  }) => {
    const { jobId } = await job(company, { status: "In Progress" });

    const result = await complete(
      as.employee(JOBS, { pg: unreachable("database") }),
      jobId
    );

    expect(result).toBeOk({ jobId, warning: expect.any(String) });
    expect(await jobOf(company, jobId)).toMatchObject({
      status: "Completed",
      quantityComplete: 4
    });
  });
});

describe("recording a production quantity", () => {
  const record = (
    ctx: Parameters<typeof production.createProductionQuantity>[0],
    company: Company,
    jobOperationId: string,
    type: "Production" | "Scrap"
  ) =>
    production.createProductionQuantity(ctx, {
      jobOperationId,
      type,
      scrapReasonId: `${company.prefix}-reason`,
      quantity: 3
    });
  const scrapReason = (company: Company) =>
    seedBatch(company, (trx) =>
      trx
        .insertInto("scrapReason")
        .values({
          id: `${company.prefix}-reason`,
          name: "Cracked",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );
  const recorded = (company: Company) =>
    company.db
      .selectFrom("productionQuantity")
      .select(["type", "scrapReasonId"])
      .where("companyId", "=", company.companyId)
      .orderBy("createdAt")
      .execute();

  test("is refused on a locked job and on another company's operation", async ({
    as,
    company,
    otherCompany
  }) => {
    await scrapReason(company);
    const locked = await job(company, { status: "Completed" });
    const foreign = await job(otherCompany, { status: "In Progress" });
    const ctx = as.employee(JOBS);

    const onLocked = await record(
      ctx,
      company,
      locked.operationId,
      "Production"
    );
    const onForeign = await record(
      ctx,
      company,
      foreign.operationId,
      "Production"
    );

    expect(onLocked).toBeRefused({ category: "rule" });
    expect(onForeign).toBeRefused({ category: "notFound" });
    expect(await recorded(company)).toEqual([]);
  });

  test("keeps a scrap reason only on scrap", async ({ as, company }) => {
    await scrapReason(company);
    const { operationId } = await job(company, { status: "In Progress" });
    const ctx = as.employee(JOBS);

    for (const type of ["Production", "Scrap"] as const) {
      expect(await record(ctx, company, operationId, type)).toBeOk();
    }

    expect(await recorded(company)).toEqual([
      { type: "Production", scrapReasonId: null },
      { type: "Scrap", scrapReasonId: `${company.prefix}-reason` }
    ]);
  });
});

describe("a job's material", () => {
  const CREATE = { "production.jobs": ["view", "create"] } as const;
  const makeMethodOf = async (company: Company, jobId: string) =>
    (
      await company.db
        .selectFrom("jobMakeMethod")
        .select("id")
        .where("jobId", "=", jobId)
        .executeTakeFirstOrThrow()
    ).id;
  const material = async (
    company: Company,
    jobId: string,
    methodOf = jobId
  ) => ({
    id: `${company.prefix}-new`,
    jobId,
    jobMakeMethodId: await makeMethodOf(company, methodOf),
    description: "Washer",
    itemType: "Part" as const,
    methodType: "Pull from Inventory" as const,
    itemId: company.partId,
    kit: false,
    order: 1,
    quantity: 3,
    requiresBatchTracking: false,
    requiresSerialTracking: false,
    unitCost: 0,
    unitOfMeasureCode: "EA"
  });
  const materialsOf = (company: Company, jobId: string) =>
    company.db
      .selectFrom("jobMaterial")
      .select(["id", "quantity", "estimatedQuantity"])
      .where("jobId", "=", jobId)
      .where("id", "=", `${company.prefix}-new`)
      .execute();

  test("leaves an unreleased job's estimates to the release, and recalculates a released job's", async ({
    as,
    company
  }) => {
    const draft = await job(company, { status: "Planned" });
    const planned = await production.createJobMaterial(
      as.employee(CREATE),
      await material(company, draft.jobId)
    );
    expect(planned).toBeOk({ id: `${company.prefix}-new` });
    // Not 3 for each of 4 assemblies: the release works that out.
    expect(
      (await materialsOf(company, draft.jobId))[0]?.estimatedQuantity
    ).not.toBe(12);
    await seedBatch(company, (trx) =>
      trx
        .deleteFrom("jobMaterial")
        .where("id", "=", `${company.prefix}-new`)
        .execute()
    );

    const ready = await job(company, { status: "Ready" }, "2");
    const released = await production.createJobMaterial(
      as.employee(CREATE),
      await material(company, ready.jobId)
    );
    expect(released).toBeOk();
    expect(await materialsOf(company, ready.jobId)).toEqual([
      { id: `${company.prefix}-new`, quantity: 3, estimatedQuantity: 12 }
    ]);
  });

  test("is refused on a make method that is not the job's, and in another company's job", async ({
    as,
    company,
    otherCompany
  }) => {
    const { jobId } = await job(company);
    const other = await job(company, {}, "2");
    const foreign = await job(otherCompany);

    const otherMethod = await production.createJobMaterial(
      as.employee(CREATE),
      await material(company, jobId, other.jobId)
    );
    const foreignJob = await production.createJobMaterial(as.employee(CREATE), {
      ...(await material(otherCompany, foreign.jobId)),
      itemId: company.partId
    });

    expect(otherMethod).toBeRefused({ category: "notFound" });
    expect(foreignJob).toBeRefused({ category: "notFound" });
    expect(await materialsOf(company, jobId)).toEqual([]);
    expect(await materialsOf(company, other.jobId)).toEqual([]);
    expect(await materialsOf(otherCompany, foreign.jobId)).toEqual([]);
  });

  test("is not updated through another job", async ({ as, company }) => {
    const { jobId, materialId } = await job(company);
    const other = await job(company, {}, "2");

    const result = await production.updateJobMaterial(as.employee(JOBS), {
      ...(await material(company, other.jobId)),
      id: materialId
    });

    expect(result).toBeRefused({ category: "notFound" });
    expect(
      await company.db
        .selectFrom("jobMaterial")
        .select(["jobId", "quantity"])
        .where("id", "=", materialId)
        .executeTakeFirstOrThrow()
    ).toEqual({ jobId, quantity: 2 });
  });
});

describe("pinning an operation's need-by date", () => {
  test("pins the company's operation and tells the scheduler; another company's matches nothing", async ({
    as,
    company,
    otherCompany
  }) => {
    const our = await job(company);
    const their = await job(otherCompany);
    const pin = (id: string) =>
      production.setJobOperationDueDate(as.employee(JOBS), {
        id,
        dueDate: "2026-11-02"
      });

    expect(await pin(their.operationId)).toBeRefused({ category: "notFound" });
    expect(await operationOf(otherCompany, their.operationId)).toMatchObject({
      dueDate: null,
      manuallyScheduled: false
    });
    expect(await scheduleNotices(company)).toBe(0);

    expect(await pin(our.operationId)).toBeOk({
      id: our.operationId
    });
    expect(await operationOf(company, our.operationId)).toMatchObject({
      dueDate: "2026-11-02",
      manuallyScheduled: true
    });
    expect(await scheduleNotices(company)).toBe(1);
  });
});

// A card dropped on the schedule boards.
describe("a card on the operations board", () => {
  /** A Ready job's operation, and a work center it may move to. */
  async function board(company: Company) {
    const made = await job(company, { status: "Ready" });
    const { processId } = await company.db
      .selectFrom("jobOperation")
      .select("processId")
      .where("id", "=", made.operationId)
      .executeTakeFirstOrThrow();
    const workCenterId = await createWorkCenter(company);
    await seedBatch(company, async (trx) => {
      await trx
        .insertInto("workCenterProcess")
        .values({
          workCenterId,
          processId: processId!,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .updateTable("jobOperation")
        .set({ status: "Ready" })
        .where("id", "=", made.operationId)
        .execute();
    });
    return { ...made, workCenterId, processId: processId! };
  }
  const move = (
    ctx: Parameters<typeof production.reorderScheduleOperations>[0],
    columnId: string,
    id: string
  ) =>
    production.reorderScheduleOperations(ctx, {
      columnId,
      updates: [{ id, priority: -3.5 }]
    });

  test("moves to a work center that runs its process, and tells the scheduler only on a new work center", async ({
    as,
    company
  }) => {
    const { operationId, workCenterId } = await board(company);
    const ctx = as.employee(PRIORITIES, {
      // The board page owns no table: RLS refuses its every write.
      caller: await keyCaller(company, Permissions.Production.Priorities.Edit)
    });

    const result = await move(ctx, workCenterId, operationId);
    expect(result).toBeOk({ workCenterChanged: true });
    expect(await operationOf(company, operationId)).toMatchObject({
      workCenterId,
      priority: -3.5
    });
    expect(await scheduleNotices(company)).toBe(1);

    const again = await move(ctx, workCenterId, operationId);
    expect(again.unwrap()).toEqual({ workCenterChanged: false });
    expect(await scheduleNotices(company)).toBe(1);
  });

  type Board = Awaited<ReturnType<typeof board>>;
  const refusals: [string, (f: Company, b: Board) => Promise<unknown>][] = [
    [
      "an inactive work center",
      (f, b) =>
        f.db
          .updateTable("workCenter")
          .set({ active: false })
          .where("id", "=", b.workCenterId)
          .execute()
    ],
    [
      "a work center at another location",
      (f, b) =>
        seedBatch(f, (trx) =>
          trx
            .updateTable("workCenter")
            .set({ locationId: f.otherLocationId })
            .where("id", "=", b.workCenterId)
            .execute()
        )
    ],
    [
      "a finished operation",
      (f, b) =>
        seedBatch(f, async (trx) => {
          await trx
            .updateTable("jobOperation")
            .set({ status: "Done" })
            .where("id", "=", b.operationId)
            .execute();
          // Its last operation done, the job completed: keep it open.
          await trx
            .updateTable("job")
            .set({ status: "In Progress" })
            .where("id", "=", b.jobId)
            .execute();
        })
    ],
    [
      "a locked job",
      (f, b) =>
        seedBatch(f, (trx) =>
          trx
            .updateTable("job")
            .set({ status: "Completed" })
            .where("id", "=", b.jobId)
            .execute()
        )
    ],
    [
      "a process the work center does not run",
      (f, b) =>
        seedBatch(f, (trx) =>
          trx
            .deleteFrom("workCenterProcess")
            .where("workCenterId", "=", b.workCenterId)
            .execute()
        )
    ]
  ];
  for (const [name, spoil] of refusals) {
    test(`is refused for ${name}`, async ({ as, company }) => {
      const b = await board(company);
      await spoil(company, b);
      const before = await operationOf(company, b.operationId);

      const result = await move(
        as.employee(PRIORITIES),
        b.workCenterId,
        b.operationId
      );

      expect(result).toBeRefused({ category: "rule" });
      expect(await operationOf(company, b.operationId)).toEqual(before);
      expect(await scheduleNotices(company)).toBe(0);
    });
  }

  test("is refused for another company's work center or operation", async ({
    as,
    company,
    otherCompany
  }) => {
    const our = await board(company);
    const their = await board(otherCompany);
    const before = await operationOf(otherCompany, their.operationId);
    const ctx = as.employee(PRIORITIES);

    const foreignCenter = await move(ctx, their.workCenterId, our.operationId);
    const foreignOperation = await move(
      ctx,
      our.workCenterId,
      their.operationId
    );
    const missing = await move(ctx, our.workCenterId, "no-such-operation");

    for (const result of [foreignCenter, foreignOperation, missing]) {
      expect(result).toBeRefused({ category: "rule" });
    }
    expect(await operationOf(otherCompany, their.operationId)).toEqual(before);
  });
});

describe("a card on the dates board", () => {
  const move = (
    ctx: Parameters<typeof production.moveScheduleJob>[0],
    company: Company,
    id: string,
    columnId = "2026-10-20"
  ) =>
    production.moveScheduleJob(ctx, {
      id,
      locationId: company.locationId,
      columnId,
      priority: -2
    });

  test("moves past RLS on the job, keeps its deadline type in step, and tells the scheduler", async ({
    as,
    company
  }) => {
    const { jobId } = await job(company, { deadlineType: "No Deadline" });
    const ctx = as.employee(PRIORITIES, {
      caller: await keyCaller(company, Permissions.Production.Priorities.Edit)
    });

    const dated = await move(ctx, company, jobId);
    expect(dated).toBeOk({ id: jobId });
    expect(await jobOf(company, jobId)).toMatchObject({
      dueDate: "2026-10-20",
      priority: -2,
      deadlineType: "Soft Deadline"
    });
    expect(await scheduleNotices(company)).toBe(1);

    await move(ctx, company, jobId, "unscheduled");
    expect(await jobOf(company, jobId)).toMatchObject({
      dueDate: null,
      deadlineType: "No Deadline"
    });
  });

  test("stays moved when the scheduler cannot be told", async ({
    as,
    company
  }) => {
    const { jobId } = await job(company, {});

    const moved = await refusingEvents({ companyId: company.companyId }, () =>
      move(as.employee(PRIORITIES), company, jobId)
    );

    expect(moved).toBeOk({ id: jobId });
    expect(await jobOf(company, jobId)).toMatchObject({
      dueDate: "2026-10-20"
    });
    expect(await scheduleNotices(company)).toBe(0);
  });

  test("is a conflict for a job elsewhere, locked or of another company", async ({
    as,
    company,
    otherCompany
  }) => {
    const locked = await job(company, { status: "Completed" });
    const open = await job(company, {}, "2");
    const foreign = await job(otherCompany);
    const ctx = as.employee(PRIORITIES);
    const before = [
      await jobOf(company, locked.jobId),
      await jobOf(company, open.jobId),
      await jobOf(otherCompany, foreign.jobId)
    ];

    const results = [
      await move(ctx, company, locked.jobId),
      await move(
        ctx,
        { ...company, locationId: company.otherLocationId },
        open.jobId
      ),
      await move(ctx, otherCompany, foreign.jobId)
    ];

    for (const result of results) {
      expect(result).toBeRefused({ category: "conflict" });
    }
    expect([
      await jobOf(company, locked.jobId),
      await jobOf(company, open.jobId),
      await jobOf(otherCompany, foreign.jobId)
    ]).toEqual(before);
    expect(await scheduleNotices(company)).toBe(0);
  });
});

describe("a batch's priority", () => {
  async function batch(company: Company) {
    const { operationId } = await job(company, { status: "Ready" });
    const { processId } = await company.db
      .selectFrom("jobOperation")
      .select("processId")
      .where("id", "=", operationId)
      .executeTakeFirstOrThrow();
    const batchId = `${company.prefix}-batch`;
    await seedBatch(company, async (trx) => {
      await trx
        .insertInto("jobOperationBatch")
        .values({
          id: batchId,
          readableId: "BAT-1",
          status: "Active",
          processId: processId!,
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .updateTable("jobOperation")
        .set({ status: "Ready", jobOperationBatchId: batchId })
        .where("id", "=", operationId)
        .execute();
    });
    return { batchId, operationId };
  }
  const BATCHES = { "production.batches": ["view", "update"] } as const;

  test("moves its open operations past RLS on the operations, and is refused when it has none", async ({
    as,
    company
  }) => {
    const { batchId, operationId } = await batch(company);
    const ctx = as.employee(BATCHES, {
      caller: await keyCaller(company, Permissions.Production.Batches.Edit)
    });
    const set = (priority: number) =>
      production.reprioritizeBatch(ctx, { batchId, priority });

    const result = await set(3);
    expect(result.unwrap()).toMatchObject({ batchId });
    expect((await operationOf(company, operationId)).priority).toBe(3);

    await seedBatch(company, (trx) =>
      trx
        .updateTable("jobOperation")
        .set({ status: "Done" })
        .where("id", "=", operationId)
        .execute()
    );
    expect(await set(5)).toBeRefused({ category: "rule" });
    expect((await operationOf(company, operationId)).priority).toBe(3);
  });

  test("of another company is not changed", async ({ as, otherCompany }) => {
    const { batchId, operationId } = await batch(otherCompany);
    const before = await operationOf(otherCompany, operationId);

    const result = await production.reprioritizeBatch(as.employee(BATCHES), {
      batchId,
      priority: 3
    });

    expect(result).toBeRefused({
      category: "rule",
      message: "Batch unavailable"
    });
    expect(await operationOf(otherCompany, operationId)).toEqual(before);
  });
});

describe("setting jobs' deadlines", () => {
  // Draft and Planned jobs are not on the schedule yet.
  test("wakes the scheduler only when a job it places moves", async ({
    as,
    company
  }) => {
    const draft = await job(company, { status: "Draft" });
    const planned = await job(company, { status: "Planned" }, "2");
    const ready = await job(company, { status: "Ready" }, "3");
    const set = async (ids: string[]) => {
      const result = await production.setJobDeadline(as.employee(JOBS), {
        ids,
        dueDate: "2026-11-02"
      });
      expect(result).toBeOk();
      return scheduleNotices(company);
    };

    expect(await set([draft.jobId, planned.jobId])).toBe(0);
    expect(await set([draft.jobId, ready.jobId])).toBe(1);
    expect(await jobOf(company, ready.jobId)).toMatchObject({
      dueDate: "2026-11-02"
    });
  });

  test("leaves another company's job alone", async ({ as, otherCompany }) => {
    const { jobId } = await job(otherCompany, { status: "Ready" });
    const before = await jobOf(otherCompany, jobId);

    await production.setJobDeadline(as.employee(JOBS), {
      ids: [jobId],
      dueDate: "2026-11-02"
    });

    expect(await jobOf(otherCompany, jobId)).toEqual(before);
  });
});

describe("the API's shop-floor timer", () => {
  // Shop-floor time belongs to the person who did the work.
  test("records a signed-in user's Start against that user", async ({
    as,
    company
  }) => {
    const { operationId } = await mesFloor(company, { later: false });

    const started = await production.startOperationTimer(as.employee(JOBS), {
      jobOperationId: operationId,
      type: "Labor"
    });

    expect(started).toBeOk();
    expect(
      await company.db
        .selectFrom("productionEvent")
        .select(["type", "employeeId", "createdBy", "endTime"])
        .where("jobOperationId", "=", operationId)
        .where("companyId", "=", company.companyId)
        .execute()
    ).toEqual([
      { type: "Labor", employeeId: USER, createdBy: USER, endTime: null }
    ]);
  });
});

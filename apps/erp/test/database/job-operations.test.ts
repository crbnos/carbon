// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database and PostgREST; skipped without them. What
// the job and schedule board operations write, and refuse, read back from the
// rows, and whether the scheduler is told.

import { describe, expect } from "vitest";
import * as production from "~/modules/production/production.server";
import { receivedEvents, refusingEvents } from "../inngest-receiver";
import { unreachable } from "../test-context";
import {
  type Fixture,
  jobFixture,
  seed,
  USER,
  workCenterFixture
} from "./fixtures/always-post";
import { clientRefusing, keyCaller, twoCompanyTest } from "./two-companies";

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

async function job(f: Fixture, row: JobRow = {}, key = "1") {
  const made = await jobFixture(f, key, 4);
  if (Object.keys(row).length > 0) {
    await seed(f, (trx) =>
      trx.updateTable("job").set(row).where("id", "=", made.jobId).execute()
    );
  }
  return made;
}

const jobOf = (f: Fixture, id: string) =>
  f.db
    .selectFrom("job")
    .select(["status", "dueDate", "deadlineType", "priority", "quantityComplete"])
    .where("id", "=", id)
    .executeTakeFirstOrThrow();

const operationOf = (f: Fixture, id: string) =>
  f.db
    .selectFrom("jobOperation")
    .select(["workCenterId", "priority", "dueDate", "manuallyScheduled"])
    .where("id", "=", id)
    .executeTakeFirstOrThrow();

const scheduleNotices = async (f: Fixture) =>
  (await receivedEvents({ companyId: f.companyId })).filter(
    ({ name }) => name === "carbon/schedule.inputs.changed"
  ).length;

describe("pausing and reopening a job", () => {
  for (const [operation, from, to] of [
    ["pauseJob", "Ready", "Paused"],
    ["pauseJob", "In Progress", "Paused"],
    ["resumeJob", "Paused", "Ready"],
    ["reopenJob", "Cancelled", "Draft"],
    ["reopenJob", "Completed", "In Progress"]
  ] as const) {
    twoCompanyTest(`${operation} moves a ${from} job to ${to}`, async ({ ours, as }) => {
      const { jobId } = await job(ours, { status: from });

      const result = await production[operation](as.employee(JOBS), { jobId });

      expect(result).toEqual({ data: { jobId, status: to }, error: null });
      expect((await jobOf(ours, jobId)).status).toBe(to);
    });
  }

  for (const [operation, status] of [
    ["pauseJob", "Draft"],
    ["resumeJob", "Draft"],
    ["reopenJob", "In Progress"]
  ] as const) {
    twoCompanyTest(`${operation} refuses a ${status} job`, async ({ ours, as }) => {
      const { jobId } = await job(ours, { status });

      const result = await production[operation](as.employee(JOBS), { jobId });

      expect(result.error?.category).toBe("rule");
      expect((await jobOf(ours, jobId)).status).toBe(status);
    });
  }

  for (const [operation, status] of [
    ["pauseJob", "Ready"],
    ["resumeJob", "Paused"],
    ["reopenJob", "Cancelled"]
  ] as const) {
    twoCompanyTest(`${operation} does not find another company's job`, async ({ theirs, as }) => {
      const { jobId } = await job(theirs, { status });

      const result = await production[operation](as.employee(JOBS), { jobId });

      expect(result.error?.category).toBe("notFound");
      expect((await jobOf(theirs, jobId)).status).toBe(status);
    });
  }

  twoCompanyTest("a status that changes after it is read is a conflict, not overwritten", async ({ ours, as }) => {
    const { jobId } = await job(ours, { status: "Ready" });
    const caller = clientRefusing(async ({ method, path }) => {
      if (method === "PATCH" && path === "job") {
        await ours.db
          .updateTable("job")
          .set({ status: "Cancelled" })
          .where("id", "=", jobId)
          .execute();
      }
      return false;
    });

    const result = await production.pauseJob(as.employee(JOBS, { caller }), {
      jobId
    });

    expect(result.error?.category).toBe("conflict");
    expect((await jobOf(ours, jobId)).status).toBe("Cancelled");
  });

  twoCompanyTest("resuming is refused while manufacturing is blocked", async ({ ours, as }) => {
    const { jobId } = await job(ours, { status: "Paused" });
    await seed(ours, (trx) =>
      trx
        .updateTable("itemReplenishment")
        .set({ manufacturingBlocked: true })
        .where("itemId", "=", ours.assemblyId)
        .execute()
    );

    const result = await production.resumeJob(as.employee(JOBS), { jobId });

    expect(result.error?.category).toBe("rule");
    expect((await jobOf(ours, jobId)).status).toBe("Paused");
  });

  // Only a serialized item completes to a fixed asset.
  twoCompanyTest("resuming is refused for a Make to Asset job whose item cannot become the asset", async ({ ours, as }) => {
    const { jobId } = await job(ours);
    const fixedAssetClassId = `${ours.prefix}-class`;
    await seed(ours, async (trx) => {
      await trx
        .insertInto("fixedAssetClass")
        .values({
          id: fixedAssetClassId,
          name: "Machines",
          assetAccountId: ours.account("filler"),
          accumulatedDepreciationAccountId: ours.account("filler"),
          depreciationExpenseAccountId: ours.account("filler"),
          writeOffAccountId: ours.account("filler"),
          writeDownAccountId: ours.account("filler"),
          lossOnDisposalAccountId: ours.account("filler"),
          gainOnDisposalAccountId: ours.account("filler"),
          companyId: ours.companyId,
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

    expect(result.error?.category).toBe("rule");
    expect((await jobOf(ours, jobId)).status).toBe("Paused");
  });
});

describe("completing a job", () => {
  const complete = (
    ctx: Parameters<typeof production.completeJob>[0],
    jobId: string
  ) => production.completeJob(ctx, { jobId, quantityComplete: 4 });

  twoCompanyTest("is refused for another company's job, as a rule", async ({ theirs, as }) => {
    const { jobId } = await job(theirs, { status: "In Progress" });

    const result = await complete(as.employee(JOBS), jobId);

    expect(result.error?.category).toBe("rule");
    expect(await jobOf(theirs, jobId)).toMatchObject({
      status: "In Progress",
      quantityComplete: 0
    });
  });

  twoCompanyTest("is kept when returning its picked material fails, and says so", async ({ ours, as }) => {
    const { jobId } = await job(ours, { status: "In Progress" });

    const result = await complete(
      as.employee(JOBS, { pg: unreachable("database") }),
      jobId
    );

    expect(result).toEqual({
      data: { jobId, warning: expect.any(String) },
      error: null
    });
    expect(await jobOf(ours, jobId)).toMatchObject({
      status: "Completed",
      quantityComplete: 4
    });
  });
});

describe("recording a production quantity", () => {
  const record = (
    ctx: Parameters<typeof production.createProductionQuantity>[0],
    f: Fixture,
    jobOperationId: string,
    type: "Production" | "Scrap"
  ) =>
    production.createProductionQuantity(ctx, {
      jobOperationId,
      type,
      scrapReasonId: `${f.prefix}-reason`,
      quantity: 3
    });
  const scrapReason = (f: Fixture) =>
    seed(f, (trx) =>
      trx
        .insertInto("scrapReason")
        .values({
          id: `${f.prefix}-reason`,
          name: "Cracked",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute()
    );
  const recorded = (f: Fixture) =>
    f.db
      .selectFrom("productionQuantity")
      .select(["type", "scrapReasonId"])
      .where("companyId", "=", f.companyId)
      .orderBy("createdAt")
      .execute();

  twoCompanyTest("is refused on a locked job and on another company's operation", async ({ ours, theirs, as }) => {
    await scrapReason(ours);
    const locked = await job(ours, { status: "Completed" });
    const foreign = await job(theirs, { status: "In Progress" });
    const ctx = as.employee(JOBS);

    const onLocked = await record(ctx, ours, locked.operationId, "Production");
    const onForeign = await record(ctx, ours, foreign.operationId, "Production");

    expect(onLocked.error?.category).toBe("rule");
    expect(onForeign.error?.category).toBe("notFound");
    expect(await recorded(ours)).toEqual([]);
  });

  twoCompanyTest("keeps a scrap reason only on scrap", async ({ ours, as }) => {
    await scrapReason(ours);
    const { operationId } = await job(ours, { status: "In Progress" });
    const ctx = as.employee(JOBS);

    for (const type of ["Production", "Scrap"] as const) {
      expect((await record(ctx, ours, operationId, type)).error).toBeNull();
    }

    expect(await recorded(ours)).toEqual([
      { type: "Production", scrapReasonId: null },
      { type: "Scrap", scrapReasonId: `${ours.prefix}-reason` }
    ]);
  });
});

describe("a job's material", () => {
  const CREATE = { "production.jobs": ["view", "create"] } as const;
  const makeMethodOf = async (f: Fixture, jobId: string) =>
    (
      await f.db
        .selectFrom("jobMakeMethod")
        .select("id")
        .where("jobId", "=", jobId)
        .executeTakeFirstOrThrow()
    ).id;
  const material = async (f: Fixture, jobId: string, methodOf = jobId) => ({
    id: `${f.prefix}-new`,
    jobId,
    jobMakeMethodId: await makeMethodOf(f, methodOf),
    description: "Washer",
    itemType: "Part" as const,
    methodType: "Pull from Inventory" as const,
    itemId: f.partId,
    kit: false,
    order: 1,
    quantity: 3,
    requiresBatchTracking: false,
    requiresSerialTracking: false,
    unitCost: 0,
    unitOfMeasureCode: "EA"
  });
  const materialsOf = (f: Fixture, jobId: string) =>
    f.db
      .selectFrom("jobMaterial")
      .select(["id", "quantity", "estimatedQuantity"])
      .where("jobId", "=", jobId)
      .where("id", "=", `${f.prefix}-new`)
      .execute();

  twoCompanyTest("leaves an unreleased job's estimates to the release, and recalculates a released job's", async ({ ours, as }) => {
    const draft = await job(ours, { status: "Planned" });
    const planned = await production.createJobMaterial(
      as.employee(CREATE),
      await material(ours, draft.jobId)
    );
    expect(planned).toEqual({ data: { id: `${ours.prefix}-new` }, error: null });
    // Not 3 for each of 4 assemblies: the release works that out.
    expect((await materialsOf(ours, draft.jobId))[0]?.estimatedQuantity).not.toBe(12);
    await seed(ours, (trx) =>
      trx.deleteFrom("jobMaterial").where("id", "=", `${ours.prefix}-new`).execute()
    );

    const ready = await job(ours, { status: "Ready" }, "2");
    const released = await production.createJobMaterial(
      as.employee(CREATE),
      await material(ours, ready.jobId)
    );
    expect(released.error).toBeNull();
    expect(await materialsOf(ours, ready.jobId)).toEqual([
      { id: `${ours.prefix}-new`, quantity: 3, estimatedQuantity: 12 }
    ]);
  });

  twoCompanyTest("is refused on a make method that is not the job's, and in another company's job", async ({ ours, theirs, as }) => {
    const { jobId } = await job(ours);
    const other = await job(ours, {}, "2");
    const foreign = await job(theirs);

    const otherMethod = await production.createJobMaterial(
      as.employee(CREATE),
      await material(ours, jobId, other.jobId)
    );
    const foreignJob = await production.createJobMaterial(as.employee(CREATE), {
      ...(await material(theirs, foreign.jobId)),
      itemId: ours.partId
    });

    expect(otherMethod.error?.category).toBe("notFound");
    expect(foreignJob.error?.category).toBe("notFound");
    expect(await materialsOf(ours, jobId)).toEqual([]);
    expect(await materialsOf(ours, other.jobId)).toEqual([]);
    expect(await materialsOf(theirs, foreign.jobId)).toEqual([]);
  });

  twoCompanyTest("is not updated through another job", async ({ ours, as }) => {
    const { jobId, materialId } = await job(ours);
    const other = await job(ours, {}, "2");

    const result = await production.updateJobMaterial(as.employee(JOBS), {
      ...(await material(ours, other.jobId)),
      id: materialId
    });

    expect(result.error?.category).toBe("notFound");
    expect(
      await ours.db
        .selectFrom("jobMaterial")
        .select(["jobId", "quantity"])
        .where("id", "=", materialId)
        .executeTakeFirstOrThrow()
    ).toEqual({ jobId, quantity: 2 });
  });
});

describe("pinning an operation's need-by date", () => {
  twoCompanyTest("pins the company's operation and tells the scheduler; another company's matches nothing", async ({ ours, theirs, as }) => {
    const our = await job(ours);
    const their = await job(theirs);
    const pin = (id: string) =>
      production.setJobOperationDueDate(as.employee(JOBS), {
        id,
        dueDate: "2026-11-02"
      });

    expect((await pin(their.operationId)).error?.category).toBe("notFound");
    expect(await operationOf(theirs, their.operationId)).toMatchObject({
      dueDate: null,
      manuallyScheduled: false
    });
    expect(await scheduleNotices(ours)).toBe(0);

    expect(await pin(our.operationId)).toEqual({
      data: { id: our.operationId },
      error: null
    });
    expect(await operationOf(ours, our.operationId)).toMatchObject({
      dueDate: "2026-11-02",
      manuallyScheduled: true
    });
    expect(await scheduleNotices(ours)).toBe(1);
  });
});

// A card dropped on the schedule boards.
describe("a card on the operations board", () => {
  /** A Ready job's operation, and a work center it may move to. */
  async function board(f: Fixture) {
    const made = await job(f, { status: "Ready" });
    const { processId } = await f.db
      .selectFrom("jobOperation")
      .select("processId")
      .where("id", "=", made.operationId)
      .executeTakeFirstOrThrow();
    const workCenterId = await workCenterFixture(f);
    await seed(f, async (trx) => {
      await trx
        .insertInto("workCenterProcess")
        .values({
          workCenterId,
          processId: processId!,
          companyId: f.companyId,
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

  twoCompanyTest("moves to a work center that runs its process, and tells the scheduler only on a new work center", async ({ ours, as }) => {
    const { operationId, workCenterId } = await board(ours);
    const ctx = as.employee(PRIORITIES, {
      // The board page owns no table: RLS refuses its every write.
      caller: await keyCaller(ours, { "production.priorities": "Edit" })
    });

    const result = await move(ctx, workCenterId, operationId);
    expect(result).toEqual({ data: { workCenterChanged: true }, error: null });
    expect(await operationOf(ours, operationId)).toMatchObject({
      workCenterId,
      priority: -3.5
    });
    expect(await scheduleNotices(ours)).toBe(1);

    const again = await move(ctx, workCenterId, operationId);
    expect(again.data).toEqual({ workCenterChanged: false });
    expect(await scheduleNotices(ours)).toBe(1);
  });

  type Board = Awaited<ReturnType<typeof board>>;
  const refusals: [string, (f: Fixture, b: Board) => Promise<unknown>][] = [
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
        seed(f, (trx) =>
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
        seed(f, async (trx) => {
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
        seed(f, (trx) =>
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
        seed(f, (trx) =>
          trx
            .deleteFrom("workCenterProcess")
            .where("workCenterId", "=", b.workCenterId)
            .execute()
        )
    ]
  ];
  for (const [name, spoil] of refusals) {
    twoCompanyTest(`is refused for ${name}`, async ({ ours, as }) => {
      const b = await board(ours);
      await spoil(ours, b);
      const before = await operationOf(ours, b.operationId);

      const result = await move(
        as.employee(PRIORITIES),
        b.workCenterId,
        b.operationId
      );

      expect(result.error?.category).toBe("rule");
      expect(await operationOf(ours, b.operationId)).toEqual(before);
      expect(await scheduleNotices(ours)).toBe(0);
    });
  }

  twoCompanyTest("is refused for another company's work center or operation", async ({ ours, theirs, as }) => {
    const our = await board(ours);
    const their = await board(theirs);
    const before = await operationOf(theirs, their.operationId);
    const ctx = as.employee(PRIORITIES);

    const foreignCenter = await move(ctx, their.workCenterId, our.operationId);
    const foreignOperation = await move(ctx, our.workCenterId, their.operationId);
    const missing = await move(ctx, our.workCenterId, "no-such-operation");

    for (const result of [foreignCenter, foreignOperation, missing]) {
      expect(result.error?.category).toBe("rule");
    }
    expect(await operationOf(theirs, their.operationId)).toEqual(before);
  });
});

describe("a card on the dates board", () => {
  const move = (
    ctx: Parameters<typeof production.moveScheduleJob>[0],
    f: Fixture,
    id: string,
    columnId = "2026-10-20"
  ) =>
    production.moveScheduleJob(ctx, {
      id,
      locationId: f.locationId,
      columnId,
      priority: -2
    });

  twoCompanyTest("moves past RLS on the job, keeps its deadline type in step, and tells the scheduler", async ({ ours, as }) => {
    const { jobId } = await job(ours, { deadlineType: "No Deadline" });
    const ctx = as.employee(PRIORITIES, {
      caller: await keyCaller(ours, { "production.priorities": "Edit" })
    });

    const dated = await move(ctx, ours, jobId);
    expect(dated).toEqual({ data: { id: jobId }, error: null });
    expect(await jobOf(ours, jobId)).toMatchObject({
      dueDate: "2026-10-20",
      priority: -2,
      deadlineType: "Soft Deadline"
    });
    expect(await scheduleNotices(ours)).toBe(1);

    await move(ctx, ours, jobId, "unscheduled");
    expect(await jobOf(ours, jobId)).toMatchObject({
      dueDate: null,
      deadlineType: "No Deadline"
    });
  });

  twoCompanyTest("stays moved when the scheduler cannot be told", async ({ ours, as }) => {
    const { jobId } = await job(ours, {});

    const moved = await refusingEvents({ companyId: ours.companyId }, () =>
      move(as.employee(PRIORITIES), ours, jobId)
    );

    expect(moved).toEqual({ data: { id: jobId }, error: null });
    expect(await jobOf(ours, jobId)).toMatchObject({ dueDate: "2026-10-20" });
    expect(await scheduleNotices(ours)).toBe(0);
  });

  twoCompanyTest("is a conflict for a job elsewhere, locked or of another company", async ({ ours, theirs, as }) => {
    const locked = await job(ours, { status: "Completed" });
    const open = await job(ours, {}, "2");
    const foreign = await job(theirs);
    const ctx = as.employee(PRIORITIES);
    const before = [
      await jobOf(ours, locked.jobId),
      await jobOf(ours, open.jobId),
      await jobOf(theirs, foreign.jobId)
    ];

    const results = [
      await move(ctx, ours, locked.jobId),
      await move(
        ctx,
        { ...ours, locationId: ours.otherLocationId },
        open.jobId
      ),
      await move(ctx, theirs, foreign.jobId)
    ];

    for (const result of results) {
      expect(result.error?.category).toBe("conflict");
    }
    expect([
      await jobOf(ours, locked.jobId),
      await jobOf(ours, open.jobId),
      await jobOf(theirs, foreign.jobId)
    ]).toEqual(before);
    expect(await scheduleNotices(ours)).toBe(0);
  });
});

describe("a batch's priority", () => {
  async function batch(f: Fixture) {
    const { operationId } = await job(f, { status: "Ready" });
    const { processId } = await f.db
      .selectFrom("jobOperation")
      .select("processId")
      .where("id", "=", operationId)
      .executeTakeFirstOrThrow();
    const batchId = `${f.prefix}-batch`;
    await seed(f, async (trx) => {
      await trx
        .insertInto("jobOperationBatch")
        .values({
          id: batchId,
          readableId: "BAT-1",
          status: "Active",
          processId: processId!,
          locationId: f.locationId,
          companyId: f.companyId,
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

  twoCompanyTest("moves its open operations past RLS on the operations, and is refused when it has none", async ({ ours, as }) => {
    const { batchId, operationId } = await batch(ours);
    const ctx = as.employee(BATCHES, {
      caller: await keyCaller(ours, { "production.batches": "Edit" })
    });
    const set = (priority: number) =>
      production.reprioritizeBatch(ctx, { batchId, priority });

    const result = await set(3);
    expect(result).toMatchObject({ data: { batchId }, error: null });
    expect((await operationOf(ours, operationId)).priority).toBe(3);

    await seed(ours, (trx) =>
      trx
        .updateTable("jobOperation")
        .set({ status: "Done" })
        .where("id", "=", operationId)
        .execute()
    );
    expect((await set(5)).error?.category).toBe("rule");
    expect((await operationOf(ours, operationId)).priority).toBe(3);
  });

  twoCompanyTest("of another company is not changed", async ({ theirs, as }) => {
    const { batchId, operationId } = await batch(theirs);
    const before = await operationOf(theirs, operationId);

    const result = await production.reprioritizeBatch(as.employee(BATCHES), {
      batchId,
      priority: 3
    });

    expect(result.error).not.toBeNull();
    expect(await operationOf(theirs, operationId)).toEqual(before);
  });
});

describe("setting jobs' deadlines", () => {
  // Draft and Planned jobs are not on the schedule yet.
  twoCompanyTest("wakes the scheduler only when a job it places moves", async ({ ours, as }) => {
    const draft = await job(ours, { status: "Draft" });
    const planned = await job(ours, { status: "Planned" }, "2");
    const ready = await job(ours, { status: "Ready" }, "3");
    const set = async (ids: string[]) => {
      const result = await production.setJobDeadline(as.employee(JOBS), {
        ids,
        dueDate: "2026-11-02"
      });
      expect(result.error).toBeNull();
      return scheduleNotices(ours);
    };

    expect(await set([draft.jobId, planned.jobId])).toBe(0);
    expect(await set([draft.jobId, ready.jobId])).toBe(1);
    expect(await jobOf(ours, ready.jobId)).toMatchObject({
      dueDate: "2026-11-02"
    });
  });

  twoCompanyTest("leaves another company's job alone", async ({ theirs, as }) => {
    const { jobId } = await job(theirs, { status: "Ready" });
    const before = await jobOf(theirs, jobId);

    await production.setJobDeadline(as.employee(JOBS), {
      ids: [jobId],
      dueDate: "2026-11-02"
    });

    expect(await jobOf(theirs, jobId)).toEqual(before);
  });
});

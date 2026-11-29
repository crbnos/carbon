// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database and PostgREST; skipped without them.
// Releasing and planning jobs and batches: what is released, skipped or
// refused, and what each step leaves behind when a later one fails.

import { sql } from "kysely";
import { describe, expect } from "vitest";
import * as production from "~/modules/production/production.server";
import { receivedEvents } from "../inngest-receiver";
import {
  type Fixture,
  jobFixture,
  seed,
  USER,
  workCenterFixture
} from "./fixtures/always-post";
import { withRefusedWrites } from "./fixtures/local-database";
import { clientRefusing, twoCompanyTest } from "./two-companies";

const JOBS = { "production.jobs": "all" } as const;
const BATCHES = { "production.batches": "all", "production.jobs": "all" } as const;

type JobStatus = "Draft" | "Planned" | "Ready" | "In Progress" | "Cancelled";

async function job(
  f: Fixture,
  key: string,
  row: { status?: JobStatus; locationId?: string } = {}
) {
  const made = await jobFixture(f, key, 4);
  await seed(f, (trx) =>
    trx
      .updateTable("job")
      .set({ status: "Planned", ...row })
      .where("id", "=", made.jobId)
      .execute()
  );
  return made;
}

const jobsOf = async (f: Fixture) =>
  Object.fromEntries(
    (
      await f.db
        .selectFrom("job")
        .select(["id", "status", "releasedDate"])
        .where("companyId", "=", f.companyId)
        .execute()
    ).map(({ id, ...row }) => [id, row])
  );

const statusesOf = async (f: Fixture) =>
  Object.fromEntries(
    Object.entries(await jobsOf(f)).map(([id, row]) => [id, row.status])
  );

/** How much of the material the job's last recalculation asked for. */
const requirementOf = async (f: Fixture, materialId: string) =>
  (
    await f.db
      .selectFrom("jobMaterial")
      .select("estimatedQuantity")
      .where("id", "=", materialId)
      .executeTakeFirstOrThrow()
  ).estimatedQuantity;

/** What the last MRP run counted: the part's demand, the assembly's supply. */
const mrpOf = async (f: Fixture) => ({
  demand: (
    await f.db
      .selectFrom("demandActual")
      .select("actualQuantity")
      .where("companyId", "=", f.companyId)
      .where("itemId", "=", f.partId)
      .where("actualQuantity", ">", 0)
      .execute()
  ).map((row) => row.actualQuantity),
  supply: (
    await f.db
      .selectFrom("supplyActual")
      .select("actualQuantity")
      .where("companyId", "=", f.companyId)
      .where("itemId", "=", f.assemblyId)
      .where("actualQuantity", ">", 0)
      .execute()
  ).map((row) => row.actualQuantity)
});

const scheduledLocations = async (f: Fixture) =>
  (
    await f.db
      .selectFrom("locationScheduleRun")
      .select("locationId")
      .where("companyId", "=", f.companyId)
      .execute()
  )
    .map((row) => row.locationId)
    .sort();

/** Fails every MRP run: its first read of open demand is refused. */
const withoutMrp = () =>
  clientRefusing(({ path }) => path === "openSalesOrderLines");

describe("releaseCheckedJobs", () => {
  const release = (
    ctx: Parameters<typeof production.releaseCheckedJobs>[0],
    jobIds: string[]
  ) =>
    production.releaseCheckedJobs(ctx, {
      jobIds,
      purchaseOrdersBySupplierId: {}
    });

  twoCompanyTest("recalculates and plans the job, then makes it Ready", async ({ ours, as }) => {
    const { jobId, materialId } = await job(ours, "1");

    const result = await release(as.employee(JOBS), [jobId]);

    expect(result.data).toEqual({
      failure: null,
      purchaseOrdersBySupplierId: {},
      releasedJobIds: [jobId],
      warnings: []
    });
    expect(await jobsOf(ours)).toEqual({
      [jobId]: { status: "Ready", releasedDate: expect.anything() }
    });
    // Two of the part for each of 4 assemblies, and MRP saw that demand.
    expect(await requirementOf(ours, materialId)).toBe(8);
    expect(await mrpOf(ours)).toEqual({ demand: [8], supply: [4] });
  });

  twoCompanyTest("releases past a failed MRP run", async ({ ours, as }) => {
    const { jobId } = await job(ours, "1");

    const result = await release(as.employee(JOBS, { system: withoutMrp() }), [
      jobId
    ]);

    expect(result.data).toMatchObject({ failure: null, releasedJobIds: [jobId] });
    expect(await mrpOf(ours)).toEqual({ demand: [], supply: [] });
  });

  twoCompanyTest("stops at a job no longer Draft or Planned", async ({ ours, as }) => {
    const cancelled = await job(ours, "1", { status: "Cancelled" });
    const planned = await job(ours, "2");

    const result = await release(as.employee(JOBS), [
      cancelled.jobId,
      planned.jobId
    ]);

    expect(result.data).toMatchObject({
      failure: { category: "conflict" },
      releasedJobIds: []
    });
    expect(await statusesOf(ours)).toEqual({
      [cancelled.jobId]: "Cancelled",
      [planned.jobId]: "Planned"
    });
  });

  twoCompanyTest("never releases another company's job", async ({ theirs, as }) => {
    const { jobId } = await job(theirs, "1");

    const result = await release(as.employee(JOBS), [jobId]);

    expect(result.data?.releasedJobIds ?? []).toEqual([]);
    expect(await statusesOf(theirs)).toEqual({ [jobId]: "Planned" });
  });

  twoCompanyTest("reports a failed release-date write on a job that is released", async ({ ours, as }) => {
    const { jobId } = await job(ours, "1");

    const result = await release(
      as.employee(JOBS, {
        caller: clientRefusing(
          ({ path, body }) => path === "job" && body.includes("releasedDate")
        )
      }),
      [jobId]
    );

    expect(result.data).toMatchObject({
      failure: { category: "internal" },
      releasedJobIds: [jobId]
    });
    expect(await jobsOf(ours)).toEqual({
      [jobId]: { status: "Ready", releasedDate: null }
    });
  });
});

// The planning drawer's Plan on a Draft job: MRP must never count a job as
// supply while its requirements are stale.
describe("planDraftJob", () => {
  twoCompanyTest("recalculates the job, makes it Planned, then runs MRP", async ({ ours, as }) => {
    const { jobId, materialId } = await job(ours, "1", { status: "Draft" });

    const result = await production.planDraftJob(as.employee(JOBS), { jobId });

    expect(result).toEqual({ data: { warning: null }, error: null });
    expect(await statusesOf(ours)).toEqual({ [jobId]: "Planned" });
    expect(await requirementOf(ours, materialId)).toBe(8);
    // A Draft job is no supply: MRP ran after the job was Planned.
    expect(await mrpOf(ours)).toEqual({ demand: [8], supply: [4] });
  });

  twoCompanyTest("refuses a job that is not Draft, or another company's, before recalculating it", async ({ ours, theirs, as }) => {
    const planned = await job(ours, "1");
    const foreign = await job(theirs, "1", { status: "Draft" });
    const plan = (jobId: string) =>
      production.planDraftJob(as.employee(JOBS), { jobId });

    expect((await plan(planned.jobId)).error?.category).toBe("conflict");
    expect((await plan(foreign.jobId)).error?.category).toBe("notFound");
    expect(await requirementOf(ours, planned.materialId)).toBe(2);
    expect(await requirementOf(theirs, foreign.materialId)).toBe(2);
    expect(await statusesOf(theirs)).toEqual({ [foreign.jobId]: "Draft" });
  });

  twoCompanyTest("leaves the job Draft, and runs no MRP, when the recalculation fails", async ({ ours, as }) => {
    const { jobId, materialId } = await job(ours, "1", { status: "Draft" });

    const result = await withRefusedWrites(
      ours.db,
      "jobMaterial",
      sql`"estimatedQuantity" = 8`,
      () => production.planDraftJob(as.employee(JOBS), { jobId })
    );

    expect(result.error?.category).toBe("internal");
    expect(await statusesOf(ours)).toEqual({ [jobId]: "Draft" });
    expect(await requirementOf(ours, materialId)).toBe(2);
    expect(await mrpOf(ours)).toEqual({ demand: [], supply: [] });
  });

  twoCompanyTest("runs no MRP when the job left Draft during the recalculation", async ({ ours, as }) => {
    const { jobId } = await job(ours, "1", { status: "Draft" });
    const ctx = as.employee(JOBS, {
      // Someone else releases the job just before its status is written.
      caller: clientRefusing(async ({ method, path }) => {
        if (method === "PATCH" && path === "job") {
          await ours.db
            .updateTable("job")
            .set({ status: "Ready" })
            .where("id", "=", jobId)
            .execute();
        }
        return false;
      })
    });

    const result = await production.planDraftJob(ctx, { jobId });

    expect(result.error?.category).toBe("conflict");
    expect(await statusesOf(ours)).toEqual({ [jobId]: "Ready" });
    expect(await mrpOf(ours)).toEqual({ demand: [], supply: [] });
  });

  twoCompanyTest("keeps the job Planned and warns when MRP fails", async ({ ours, as }) => {
    const { jobId } = await job(ours, "1", { status: "Draft" });

    const result = await production.planDraftJob(
      as.employee(JOBS, { system: withoutMrp() }),
      { jobId }
    );

    expect(result.data?.warning).toEqual(expect.any(String));
    expect(await statusesOf(ours)).toEqual({ [jobId]: "Planned" });
  });
});

/** Makes the job's operation outside work of the fixture's supplier. */
async function outsource(f: Fixture, operationId: string) {
  await seed(f, async (trx) => {
    const { processId } = await trx
      .selectFrom("jobOperation")
      .select("processId")
      .where("id", "=", operationId)
      .executeTakeFirstOrThrow();
    const supplierProcess = await trx
      .insertInto("supplierProcess")
      .values({
        supplierId: f.supplierId,
        processId: processId!,
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .updateTable("jobOperation")
      .set({
        operationType: "Outside Processing",
        operationSupplierProcessId: supplierProcess.id
      })
      .where("id", "=", operationId)
      .execute();
    await trx
      .insertInto("sequence")
      .values({
        table: "purchaseOrder",
        name: "Purchase Order",
        prefix: "PO-",
        companyId: f.companyId
      })
      .onConflict((oc) => oc.doNothing())
      .execute();
  });
}

const purchaseOrdersOf = (f: Fixture) =>
  f.db
    .selectFrom("purchaseOrder")
    .innerJoin(
      "purchaseOrderLine",
      "purchaseOrderLine.purchaseOrderId",
      "purchaseOrder.id"
    )
    .select(["purchaseOrder.id", "purchaseOrderLine.jobOperationId"])
    .where("purchaseOrder.companyId", "=", f.companyId)
    .execute();

describe("releaseJobs", () => {
  twoCompanyTest("releases Draft and Planned jobs in job order, schedules each location once, and lists the rest", async ({ ours, theirs, as }) => {
    const second = await job(ours, "2");
    const first = await job(ours, "1", { status: "Draft" });
    const elsewhere = await job(ours, "3", { locationId: ours.otherLocationId });
    const started = await job(ours, "4", { status: "In Progress" });
    const foreign = await job(theirs, "1");

    const { data } = await production.releaseJobs(as.employee(JOBS), {
      jobIds: [second, first, elsewhere, started, foreign].map((j) => j.jobId)
    });

    expect(data).toEqual({
      released: [
        { jobId: first.jobId, readableId: "J-1" },
        { jobId: second.jobId, readableId: "J-2" },
        { jobId: elsewhere.jobId, readableId: "J-3" }
      ],
      warnings: [],
      failed: [
        {
          jobId: foreign.jobId,
          readableId: foreign.jobId,
          message: "not found"
        }
      ],
      skipped: [
        { jobId: started.jobId, readableId: "J-4", status: "In Progress" }
      ],
      scheduled: true,
      purchaseOrdersBySupplierId: {}
    });
    expect(await statusesOf(ours)).toEqual({
      [first.jobId]: "Ready",
      [second.jobId]: "Ready",
      [elsewhere.jobId]: "Ready",
      [started.jobId]: "In Progress"
    });
    expect(await statusesOf(theirs)).toEqual({ [foreign.jobId]: "Planned" });
    expect(await scheduledLocations(ours)).toEqual(
      [ours.locationId, ours.otherLocationId].sort()
    );
  });

  twoCompanyTest("names a job that is not ready and still releases the others", async ({ ours, as }) => {
    const unready = await job(ours, "1");
    const ready = await job(ours, "2");
    await seed(ours, (trx) =>
      trx
        .deleteFrom("jobOperation")
        .where("id", "=", unready.operationId)
        .execute()
    );

    const { data } = await production.releaseJobs(as.employee(JOBS), {
      jobIds: [unready.jobId, ready.jobId]
    });

    expect(data?.released).toEqual([{ jobId: ready.jobId, readableId: "J-2" }]);
    expect(data?.failed).toEqual([
      { jobId: unready.jobId, readableId: "J-1", message: expect.any(String) }
    ]);
    expect(await statusesOf(ours)).toMatchObject({ [unready.jobId]: "Planned" });
  });

  twoCompanyTest("says so when the released jobs could not be scheduled", async ({ ours, as }) => {
    const { jobId } = await job(ours, "1");

    const { data } = await withRefusedWrites(
      ours.db,
      "locationScheduleRun",
      sql`true`,
      () => production.releaseJobs(as.employee(JOBS), { jobIds: [jobId] })
    );

    expect(data).toMatchObject({ released: [{ jobId }], scheduled: false });
    expect(await statusesOf(ours)).toEqual({ [jobId]: "Ready" });
  });

  twoCompanyTest("puts its jobs' outside work on one purchase order, which a later call keeps or must choose", async ({ ours, as }) => {
    const jobs = [
      await job(ours, "1"),
      await job(ours, "2"),
      await job(ours, "3"),
      await job(ours, "4")
    ];
    for (const { operationId } of jobs) await outsource(ours, operationId);
    const [first, second, third, fourth] = jobs as [
      (typeof jobs)[0],
      (typeof jobs)[0],
      (typeof jobs)[0],
      (typeof jobs)[0]
    ];
    const release = (
      jobIds: string[],
      choice: {
        purchaseOrdersBySupplierId?: Record<string, string>;
        carriedPurchaseOrders?: Record<string, string>;
      }
    ) =>
      production.releaseJobs(as.employee(JOBS), { jobIds, ...choice });

    const started = await release([first.jobId, second.jobId], {});
    expect(started.data?.released).toHaveLength(2);
    const [order] = await purchaseOrdersOf(ours);
    const orderId = order!.id;
    expect(started.data?.purchaseOrdersBySupplierId).toEqual({
      [ours.supplierId]: orderId
    });

    // The order is now a Draft of the supplier: nobody chose for this call.
    const unchosen = await release([third.jobId], {});
    expect(unchosen.data?.failed.map((ref) => ref.jobId)).toEqual([third.jobId]);

    // A background release's next slice carries its own order on.
    const carried = await release([third.jobId], {
      carriedPurchaseOrders: { [ours.supplierId]: orderId, other: "po-2" }
    });
    expect(carried.data?.released).toHaveLength(1);
    expect(carried.data?.purchaseOrdersBySupplierId).toEqual({
      [ours.supplierId]: orderId,
      other: "po-2"
    });

    const chosen = await release([fourth.jobId], {
      purchaseOrdersBySupplierId: { [ours.supplierId]: orderId }
    });
    expect(chosen.data?.released).toHaveLength(1);

    const lines = await purchaseOrdersOf(ours);
    expect(new Set(lines.map((line) => line.id))).toEqual(new Set([orderId]));
    expect(lines.map((line) => line.jobOperationId).sort()).toEqual(
      jobs.map((j) => j.operationId).sort()
    );
  });

  twoCompanyTest("counts and schedules a job released before its purchase orders failed", async ({ ours, as }) => {
    const { jobId, operationId } = await job(ours, "1");
    await outsource(ours, operationId);

    const { data } = await withRefusedWrites(
      ours.db,
      "purchaseOrder",
      sql`true`,
      () => production.releaseJobs(as.employee(JOBS), { jobIds: [jobId] })
    );

    expect(data?.released.map((ref) => ref.jobId)).toEqual([jobId]);
    expect(data?.warnings.map((ref) => ref.jobId)).toEqual([jobId]);
    expect(await statusesOf(ours)).toEqual({ [jobId]: "Ready" });
    expect(await scheduledLocations(ours)).toEqual([ours.locationId]);
  });

  twoCompanyTest("refuses a supplier choice for an operation of another job, and releases nothing", async ({ ours, as }) => {
    const { jobId } = await job(ours, "1");
    const other = await job(ours, "2");

    const { error } = await production.releaseJobs(as.employee(JOBS), {
      jobIds: [jobId],
      supplierProcessByOperationId: { [other.operationId]: "sp-1" }
    });

    expect(error?.category).toBe("validation");
    expect(await statusesOf(ours)).toEqual({
      [jobId]: "Planned",
      [other.jobId]: "Planned"
    });
  });
});

describe("releaseBatches", () => {
  /** A Planned batch over one job's operation. */
  async function batch(
    f: Fixture,
    key: string,
    status: "Planned" | "Completed" = "Planned"
  ) {
    const made = await job(f, key);
    const workCenterId = await workCenterFixtureNamed(f, key);
    const batchId = `${f.prefix}-batch-${key}`;
    await seed(f, async (trx) => {
      const { processId } = await trx
        .selectFrom("jobOperation")
        .select("processId")
        .where("id", "=", made.operationId)
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("jobOperationBatch")
        .values({
          id: batchId,
          readableId: `BAT-${key}`,
          status,
          processId: processId!,
          workCenterId,
          locationId: f.locationId,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .updateTable("jobOperation")
        .set({ jobOperationBatchId: batchId, workCenterId })
        .where("id", "=", made.operationId)
        .execute();
    });
    return { ...made, batchId, workCenterId };
  }
  const workCenterFixtureNamed = async (f: Fixture, key: string) => {
    const id = await workCenterFixture(f);
    await f.db
      .updateTable("workCenter")
      .set({ name: `${f.prefix} bench ${key}` })
      .where("id", "=", id)
      .execute();
    return id;
  };
  const batchStatuses = async (f: Fixture) =>
    Object.fromEntries(
      (
        await f.db
          .selectFrom("jobOperationBatch")
          .select(["id", "status"])
          .where("companyId", "=", f.companyId)
          .execute()
      ).map((row) => [row.id, row.status])
    );

  twoCompanyTest("releases a batch's jobs and the batch, tells the scheduler, and leaves the rest", async ({ ours, theirs, as }) => {
    const ready = await batch(ours, "1");
    const done = await batch(ours, "2", "Completed");
    const unready = await batch(ours, "3");
    const foreign = await batch(theirs, "1");
    await seed(ours, (trx) =>
      trx
        .insertInto("jobMakeMethod")
        .values({
          jobId: unready.jobId,
          itemId: ours.assemblyId,
          companyId: ours.companyId,
          createdBy: USER
        })
        .execute()
    );

    const { data } = await production.releaseBatches(as.employee(BATCHES), {
      batchIds: [ready, done, unready, foreign].map((b) => b.batchId)
    });

    expect(data?.released).toEqual([
      { batchId: ready.batchId, readableId: "BAT-1" }
    ]);
    expect(data?.skipped).toEqual([
      { batchId: done.batchId, readableId: "BAT-2", status: "Completed" }
    ]);
    expect(data?.failed).toEqual([
      // Not even its number is read.
      {
        batchId: foreign.batchId,
        readableId: foreign.batchId,
        message: expect.any(String)
      },
      {
        batchId: unready.batchId,
        readableId: "BAT-3",
        message: expect.any(String)
      }
    ]);
    expect(await statusesOf(ours)).toMatchObject({
      [ready.jobId]: "Ready",
      [unready.jobId]: "Planned"
    });
    expect(await batchStatuses(ours)).toEqual({
      [ready.batchId]: "Active",
      [done.batchId]: "Completed",
      [unready.batchId]: "Planned"
    });
    expect(await batchStatuses(theirs)).toEqual({ [foreign.batchId]: "Planned" });
    expect(
      (await receivedEvents({ companyId: ours.companyId }))
        .filter(({ name }) => name === "carbon/schedule.inputs.changed")
        .map(({ data }) => data.entityId)
    ).toEqual([ready.workCenterId]);
  });

  twoCompanyTest("puts its batches' outside work on one purchase order, which a later call keeps or must choose", async ({ ours, as }) => {
    const batches = [
      await batch(ours, "1"),
      await batch(ours, "2"),
      await batch(ours, "3")
    ];
    for (const { operationId } of batches) await outsource(ours, operationId);
    const [first, second, third] = batches.map((b) => b.batchId);
    const release = (
      batchIds: string[],
      carriedPurchaseOrders?: Record<string, string>
    ) =>
      production.releaseBatches(as.employee(BATCHES), {
        batchIds,
        carriedPurchaseOrders
      });

    const started = await release([first!, second!]);
    expect(started.data?.released).toHaveLength(2);
    const [order] = await purchaseOrdersOf(ours);
    expect(started.data?.purchaseOrdersBySupplierId).toEqual({
      [ours.supplierId]: order!.id
    });

    const unchosen = await release([third!]);
    expect(unchosen.data?.failed.map((ref) => ref.batchId)).toEqual([third]);

    const carried = await release([third!], { [ours.supplierId]: order!.id });
    expect(carried.data?.released.map((ref) => ref.batchId)).toEqual([third]);
    expect(
      new Set((await purchaseOrdersOf(ours)).map((line) => line.id))
    ).toEqual(new Set([order!.id]));
  });
});

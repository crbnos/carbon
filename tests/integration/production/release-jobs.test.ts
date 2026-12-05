// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// // Releasing and planning jobs and batches: what is released, skipped or
// refused, and what each step leaves behind when a later one fails.

import {
  errorIn,
  expectOk,
  expectRefusal,
  valueIn
} from "@carbon/testing/result";
import { clientRefusing } from "@tests/helpers/callers";
import {
  type Company,
  createJob,
  seed,
  USER,
  createWorkCenter
} from "@tests/helpers/company";
import { withRefusedWrites } from "@tests/helpers/database";
import { receivedEvents } from "@tests/helpers/inngest-receiver";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { describe } from "vitest";
import * as production from "~/modules/production/production.server";

const JOBS = { "production.jobs": "all" } as const;
const BATCHES = {
  "production.batches": "all",
  "production.jobs": "all"
} as const;

type JobStatus = "Draft" | "Planned" | "Ready" | "In Progress" | "Cancelled";

async function job(
  company: Company,
  key: string,
  row: { status?: JobStatus; locationId?: string } = {}
) {
  const made = await createJob(company, key, 4);
  await seed(company, (trx) =>
    trx
      .updateTable("job")
      .set({ status: "Planned", ...row })
      .where("id", "=", made.jobId)
      .execute()
  );
  return made;
}

const jobsOf = async (company: Company) =>
  Object.fromEntries(
    (
      await company.db
        .selectFrom("job")
        .select(["id", "status", "releasedDate"])
        .where("companyId", "=", company.companyId)
        .execute()
    ).map(({ id, ...row }) => [id, row])
  );

const statusesOf = async (company: Company) =>
  Object.fromEntries(
    Object.entries(await jobsOf(company)).map(([id, row]) => [id, row.status])
  );

/** How much of the material the job's last recalculation asked for. */
const requirementOf = async (company: Company, materialId: string) =>
  (
    await company.db
      .selectFrom("jobMaterial")
      .select("estimatedQuantity")
      .where("id", "=", materialId)
      .executeTakeFirstOrThrow()
  ).estimatedQuantity;

/** What the last MRP run counted: the part's demand, the assembly's supply. */
const mrpOf = async (company: Company) => ({
  demand: (
    await company.db
      .selectFrom("demandActual")
      .select("actualQuantity")
      .where("companyId", "=", company.companyId)
      .where("itemId", "=", company.partId)
      .where("actualQuantity", ">", 0)
      .execute()
  ).map((row) => row.actualQuantity),
  supply: (
    await company.db
      .selectFrom("supplyActual")
      .select("actualQuantity")
      .where("companyId", "=", company.companyId)
      .where("itemId", "=", company.assemblyId)
      .where("actualQuantity", ">", 0)
      .execute()
  ).map((row) => row.actualQuantity)
});

const scheduledLocations = async (company: Company) =>
  (
    await company.db
      .selectFrom("locationScheduleRun")
      .select("locationId")
      .where("companyId", "=", company.companyId)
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

  test("recalculates and plans the job, then makes it Ready", async ({
    as,
    company
  }) => {
    const { jobId, materialId } = await job(company, "1");

    const result = await release(as.employee(JOBS), [jobId]);

    expect(result.unwrap()).toEqual({
      failure: null,
      purchaseOrdersBySupplierId: {},
      releasedJobIds: [jobId],
      warnings: []
    });
    expect(await jobsOf(company)).toEqual({
      [jobId]: { status: "Ready", releasedDate: expect.anything() }
    });
    // Two of the part for each of 4 assemblies, and MRP saw that demand.
    expect(await requirementOf(company, materialId)).toBe(8);
    expect(await mrpOf(company)).toEqual({ demand: [8], supply: [4] });
  });

  test("releases past a failed MRP run", async ({ as, company }) => {
    const { jobId } = await job(company, "1");

    const result = await release(as.employee(JOBS, { system: withoutMrp() }), [
      jobId
    ]);

    expect(result.unwrap()).toMatchObject({
      failure: null,
      releasedJobIds: [jobId]
    });
    expect(await mrpOf(company)).toEqual({ demand: [], supply: [] });
  });

  test("stops at a job no longer Draft or Planned", async ({ as, company }) => {
    const cancelled = await job(company, "1", { status: "Cancelled" });
    const planned = await job(company, "2");

    const result = await release(as.employee(JOBS), [
      cancelled.jobId,
      planned.jobId
    ]);

    expect(result.unwrap()).toMatchObject({
      failure: { category: "conflict" },
      releasedJobIds: []
    });
    expect(await statusesOf(company)).toEqual({
      [cancelled.jobId]: "Cancelled",
      [planned.jobId]: "Planned"
    });
  });

  test("never releases another company's job", async ({ as, otherCompany }) => {
    const { jobId } = await job(otherCompany, "1");

    const result = await release(as.employee(JOBS), [jobId]);

    expect(valueIn(result)?.releasedJobIds ?? []).toEqual([]);
    expect(await statusesOf(otherCompany)).toEqual({ [jobId]: "Planned" });
  });

  test("reports a failed release-date write on a job that is released", async ({
    as,
    company
  }) => {
    const { jobId } = await job(company, "1");

    const result = await release(
      as.employee(JOBS, {
        caller: clientRefusing(
          ({ path, body }) => path === "job" && body.includes("releasedDate")
        )
      }),
      [jobId]
    );

    expect(result.unwrap()).toMatchObject({
      failure: { category: "internal" },
      releasedJobIds: [jobId]
    });
    expect(await jobsOf(company)).toEqual({
      [jobId]: { status: "Ready", releasedDate: null }
    });
  });
});

// The planning drawer's Plan on a Draft job: MRP must never count a job as
// supply while its requirements are stale.
describe("planDraftJob", () => {
  test("recalculates the job, makes it Planned, then runs MRP", async ({
    as,
    company
  }) => {
    const { jobId, materialId } = await job(company, "1", { status: "Draft" });

    const result = await production.planDraftJob(as.employee(JOBS), { jobId });

    expect(expectOk(result)).toEqual({ warning: null });
    expect(await statusesOf(company)).toEqual({ [jobId]: "Planned" });
    expect(await requirementOf(company, materialId)).toBe(8);
    // A Draft job is no supply: MRP ran after the job was Planned.
    expect(await mrpOf(company)).toEqual({ demand: [8], supply: [4] });
  });

  test("refuses a job that is not Draft, or another company's, before recalculating it", async ({
    as,
    company,
    otherCompany
  }) => {
    const planned = await job(company, "1");
    const foreign = await job(otherCompany, "1", { status: "Draft" });
    const plan = (jobId: string) =>
      production.planDraftJob(as.employee(JOBS), { jobId });

    expect(expectRefusal(await plan(planned.jobId)).category).toBe("conflict");
    expect(expectRefusal(await plan(foreign.jobId)).category).toBe("notFound");
    expect(await requirementOf(company, planned.materialId)).toBe(2);
    expect(await requirementOf(otherCompany, foreign.materialId)).toBe(2);
    expect(await statusesOf(otherCompany)).toEqual({
      [foreign.jobId]: "Draft"
    });
  });

  test("leaves the job Draft, and runs no MRP, when the recalculation fails", async ({
    as,
    company
  }) => {
    const { jobId, materialId } = await job(company, "1", { status: "Draft" });

    const result = await withRefusedWrites(
      company.db,
      "jobMaterial",
      sql`"estimatedQuantity" = 8`,
      () => production.planDraftJob(as.employee(JOBS), { jobId })
    );

    expect(expectRefusal(result).category).toBe("internal");
    expect(await statusesOf(company)).toEqual({ [jobId]: "Draft" });
    expect(await requirementOf(company, materialId)).toBe(2);
    expect(await mrpOf(company)).toEqual({ demand: [], supply: [] });
  });

  test("runs no MRP when the job left Draft during the recalculation", async ({
    as,
    company
  }) => {
    const { jobId } = await job(company, "1", { status: "Draft" });
    const ctx = as.employee(JOBS, {
      // Someone else releases the job just before its status is written.
      caller: clientRefusing(async ({ method, path }) => {
        if (method === "PATCH" && path === "job") {
          await company.db
            .updateTable("job")
            .set({ status: "Ready" })
            .where("id", "=", jobId)
            .execute();
        }
        return false;
      })
    });

    const result = await production.planDraftJob(ctx, { jobId });

    expect(expectRefusal(result).category).toBe("conflict");
    expect(await statusesOf(company)).toEqual({ [jobId]: "Ready" });
    expect(await mrpOf(company)).toEqual({ demand: [], supply: [] });
  });

  test("keeps the job Planned and warns when MRP fails", async ({
    as,
    company
  }) => {
    const { jobId } = await job(company, "1", { status: "Draft" });

    const result = await production.planDraftJob(
      as.employee(JOBS, { system: withoutMrp() }),
      { jobId }
    );

    expect(valueIn(result)?.warning).toEqual(expect.any(String));
    expect(await statusesOf(company)).toEqual({ [jobId]: "Planned" });
  });
});

/** Makes the job's operation outside work of the fixture's supplier. */
async function outsource(company: Company, operationId: string) {
  await seed(company, async (trx) => {
    const { processId } = await trx
      .selectFrom("jobOperation")
      .select("processId")
      .where("id", "=", operationId)
      .executeTakeFirstOrThrow();
    const supplierProcess = await trx
      .insertInto("supplierProcess")
      .values({
        supplierId: company.supplierId,
        processId: processId!,
        companyId: company.companyId,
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
        companyId: company.companyId
      })
      .onConflict((oc) => oc.doNothing())
      .execute();
  });
}

const purchaseOrdersOf = (company: Company) =>
  company.db
    .selectFrom("purchaseOrder")
    .innerJoin(
      "purchaseOrderLine",
      "purchaseOrderLine.purchaseOrderId",
      "purchaseOrder.id"
    )
    .select(["purchaseOrder.id", "purchaseOrderLine.jobOperationId"])
    .where("purchaseOrder.companyId", "=", company.companyId)
    .execute();

describe("releaseJobs", () => {
  test("releases Draft and Planned jobs in job order, schedules each location once, and lists the rest", async ({
    as,
    company,
    otherCompany
  }) => {
    const second = await job(company, "2");
    const first = await job(company, "1", { status: "Draft" });
    const elsewhere = await job(company, "3", {
      locationId: company.otherLocationId
    });
    const started = await job(company, "4", { status: "In Progress" });
    const foreign = await job(otherCompany, "1");

    const settled = await production.releaseJobs(as.employee(JOBS), {
      jobIds: [second, first, elsewhere, started, foreign].map((j) => j.jobId)
    });
    const data = valueIn(settled);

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
    expect(await statusesOf(company)).toEqual({
      [first.jobId]: "Ready",
      [second.jobId]: "Ready",
      [elsewhere.jobId]: "Ready",
      [started.jobId]: "In Progress"
    });
    expect(await statusesOf(otherCompany)).toEqual({
      [foreign.jobId]: "Planned"
    });
    expect(await scheduledLocations(company)).toEqual(
      [company.locationId, company.otherLocationId].sort()
    );
  });

  test("names a job that is not ready and still releases the others", async ({
    as,
    company
  }) => {
    const unready = await job(company, "1");
    const ready = await job(company, "2");
    await seed(company, (trx) =>
      trx
        .deleteFrom("jobOperation")
        .where("id", "=", unready.operationId)
        .execute()
    );

    const settled = await production.releaseJobs(as.employee(JOBS), {
      jobIds: [unready.jobId, ready.jobId]
    });
    const data = valueIn(settled);

    expect(data?.released).toEqual([{ jobId: ready.jobId, readableId: "J-2" }]);
    expect(data?.failed).toEqual([
      { jobId: unready.jobId, readableId: "J-1", message: expect.any(String) }
    ]);
    expect(await statusesOf(company)).toMatchObject({
      [unready.jobId]: "Planned"
    });
  });

  test("says so when the released jobs could not be scheduled", async ({
    as,
    company
  }) => {
    const { jobId } = await job(company, "1");

    const settled = await withRefusedWrites(
      company.db,
      "locationScheduleRun",
      sql`true`,
      () => production.releaseJobs(as.employee(JOBS), { jobIds: [jobId] })
    );
    const data = valueIn(settled);

    expect(data).toMatchObject({ released: [{ jobId }], scheduled: false });
    expect(await statusesOf(company)).toEqual({ [jobId]: "Ready" });
  });

  test("puts its jobs' outside work on one purchase order, which a later call keeps or must choose", async ({
    as,
    company
  }) => {
    const jobs = [
      await job(company, "1"),
      await job(company, "2"),
      await job(company, "3"),
      await job(company, "4")
    ];
    for (const { operationId } of jobs) await outsource(company, operationId);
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
    ) => production.releaseJobs(as.employee(JOBS), { jobIds, ...choice });

    const started = await release([first.jobId, second.jobId], {});
    expect(valueIn(started)?.released).toHaveLength(2);
    const [order] = await purchaseOrdersOf(company);
    const orderId = order!.id;
    expect(valueIn(started)?.purchaseOrdersBySupplierId).toEqual({
      [company.supplierId]: orderId
    });

    // The order is now a Draft of the supplier: nobody chose for this call.
    const unchosen = await release([third.jobId], {});
    expect(valueIn(unchosen)?.failed.map((ref) => ref.jobId)).toEqual([
      third.jobId
    ]);

    // A background release's next slice carries its own order on.
    const carried = await release([third.jobId], {
      carriedPurchaseOrders: { [company.supplierId]: orderId, other: "po-2" }
    });
    expect(valueIn(carried)?.released).toHaveLength(1);
    expect(valueIn(carried)?.purchaseOrdersBySupplierId).toEqual({
      [company.supplierId]: orderId,
      other: "po-2"
    });

    const chosen = await release([fourth.jobId], {
      purchaseOrdersBySupplierId: { [company.supplierId]: orderId }
    });
    expect(valueIn(chosen)?.released).toHaveLength(1);

    const lines = await purchaseOrdersOf(company);
    expect(new Set(lines.map((line) => line.id))).toEqual(new Set([orderId]));
    expect(lines.map((line) => line.jobOperationId).sort()).toEqual(
      jobs.map((j) => j.operationId).sort()
    );
  });

  test("counts and schedules a job released before its purchase orders failed", async ({
    as,
    company
  }) => {
    const { jobId, operationId } = await job(company, "1");
    await outsource(company, operationId);

    const settled = await withRefusedWrites(
      company.db,
      "purchaseOrder",
      sql`true`,
      () => production.releaseJobs(as.employee(JOBS), { jobIds: [jobId] })
    );
    const data = valueIn(settled);

    expect(data?.released.map((ref) => ref.jobId)).toEqual([jobId]);
    expect(data?.warnings.map((ref) => ref.jobId)).toEqual([jobId]);
    expect(await statusesOf(company)).toEqual({ [jobId]: "Ready" });
    expect(await scheduledLocations(company)).toEqual([company.locationId]);
  });

  test("refuses a supplier choice for an operation of another job, and releases nothing", async ({
    as,
    company
  }) => {
    const { jobId } = await job(company, "1");
    const other = await job(company, "2");

    const settled = await production.releaseJobs(as.employee(JOBS), {
      jobIds: [jobId],
      supplierProcessByOperationId: { [other.operationId]: "sp-1" }
    });
    const error = errorIn(settled);

    expect(error?.category).toBe("validation");
    expect(await statusesOf(company)).toEqual({
      [jobId]: "Planned",
      [other.jobId]: "Planned"
    });
  });
});

describe("releaseBatches", () => {
  /** A Planned batch over one job's operation. */
  async function batch(
    company: Company,
    key: string,
    status: "Planned" | "Completed" = "Planned"
  ) {
    const made = await job(company, key);
    const workCenterId = await workCenterFixtureNamed(company, key);
    const batchId = `${company.prefix}-batch-${key}`;
    await seed(company, async (trx) => {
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
          locationId: company.locationId,
          companyId: company.companyId,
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
  const workCenterFixtureNamed = async (company: Company, key: string) => {
    const id = await createWorkCenter(company);
    await company.db
      .updateTable("workCenter")
      .set({ name: `${company.prefix} bench ${key}` })
      .where("id", "=", id)
      .execute();
    return id;
  };
  const batchStatuses = async (company: Company) =>
    Object.fromEntries(
      (
        await company.db
          .selectFrom("jobOperationBatch")
          .select(["id", "status"])
          .where("companyId", "=", company.companyId)
          .execute()
      ).map((row) => [row.id, row.status])
    );

  test("releases a batch's jobs and the batch, tells the scheduler, and leaves the rest", async ({
    as,
    company,
    otherCompany
  }) => {
    const ready = await batch(company, "1");
    const done = await batch(company, "2", "Completed");
    const unready = await batch(company, "3");
    const foreign = await batch(otherCompany, "1");
    await seed(company, (trx) =>
      trx
        .insertInto("jobMakeMethod")
        .values({
          jobId: unready.jobId,
          itemId: company.assemblyId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );

    const settled = await production.releaseBatches(as.employee(BATCHES), {
      batchIds: [ready, done, unready, foreign].map((b) => b.batchId)
    });
    const data = valueIn(settled);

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
    expect(await statusesOf(company)).toMatchObject({
      [ready.jobId]: "Ready",
      [unready.jobId]: "Planned"
    });
    expect(await batchStatuses(company)).toEqual({
      [ready.batchId]: "Active",
      [done.batchId]: "Completed",
      [unready.batchId]: "Planned"
    });
    expect(await batchStatuses(otherCompany)).toEqual({
      [foreign.batchId]: "Planned"
    });
    expect(
      receivedEvents({ companyId: company.companyId })
        .filter(({ name }) => name === "carbon/schedule.inputs.changed")
        .map(({ data }) => data.entityId)
    ).toEqual([ready.workCenterId]);
  });

  test("puts its batches' outside work on one purchase order, which a later call keeps or must choose", async ({
    as,
    company
  }) => {
    const batches = [
      await batch(company, "1"),
      await batch(company, "2"),
      await batch(company, "3")
    ];
    for (const { operationId } of batches)
      await outsource(company, operationId);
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
    expect(valueIn(started)?.released).toHaveLength(2);
    const [order] = await purchaseOrdersOf(company);
    expect(valueIn(started)?.purchaseOrdersBySupplierId).toEqual({
      [company.supplierId]: order!.id
    });

    const unchosen = await release([third!]);
    expect(valueIn(unchosen)?.failed.map((ref) => ref.batchId)).toEqual([
      third
    ]);

    const carried = await release([third!], {
      [company.supplierId]: order!.id
    });
    expect(valueIn(carried)?.released.map((ref) => ref.batchId)).toEqual([
      third
    ]);
    expect(
      new Set((await purchaseOrdersOf(company)).map((line) => line.id))
    ).toEqual(new Set([order!.id]));
  });
});

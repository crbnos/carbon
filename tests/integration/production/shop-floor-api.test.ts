// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What a shop-floor app does over API v1: issue material, complete a tracked
// operation, and record a step. Each runs the body the MES runs, against the
// operator: the one signed in, or the employee an API key names.

import {
  type Actor,
  createServiceContext
} from "@carbon/api/service-fn.server";
import {
  type Company,
  createCompany,
  createEmployee,
  createJob,
  seedBatch,
  USER
} from "@tests/helpers/company";
import { stockPart } from "@tests/helpers/documents";
import { mesFloor } from "@tests/helpers/mes-floor";
import { pageClaims } from "@tests/helpers/page-claims";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import {
  completeOperation,
  deleteJobOperationStepRecord,
  getOperationOpenUnits,
  issueJobMaterial,
  issueTrackedJobMaterial,
  recordJobOperationStep,
  startOperationTimer
} from "~/modules/production/production.server";

const client = getTestServiceRoleClient();

function contextFor(f: Company, as: "operator" | "apiKey") {
  const all = [f.companyId];
  const permissions = pageClaims({
    production: { view: all, create: all, update: all, delete: all }
  });
  const actor: Actor =
    as === "operator"
      ? { type: "user", role: "employee", userId: USER, permissions }
      : { type: "apiKey", createdBy: USER, permissions };
  return createServiceContext({
    actor,
    company: { id: f.companyId, groupId: f.groupId },
    caller: client,
    system: () => client,
    pg: () => f.db,
    kv: () => {
      throw new Error("No shop-floor write reads the cache");
    }
  });
}

async function issuedOf(f: Company, materialId: string) {
  const row = await f.db
    .selectFrom("jobMaterial")
    .select("quantityIssued")
    .where("id", "=", materialId)
    .executeTakeFirstOrThrow();
  return Number(row.quantityIssued ?? 0);
}

async function stepOn(f: Company, operationId: string) {
  const id = `${f.prefix}-step`;
  await seedBatch(f, (trx) =>
    trx
      .insertInto("jobOperationStep")
      .values({
        id,
        operationId,
        name: "Check the seal",
        type: "Value",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

async function stepRecords(f: Company, jobOperationStepId: string) {
  return f.db
    .selectFrom("jobOperationStepRecord")
    .select(["index", "value", "createdBy"])
    .where("jobOperationStepId", "=", jobOperationStepId)
    .execute();
}

/** A job that needs one kit of a batch-tracked item, the unit it builds, and
 *  a lot of five kits at the job's location. */
async function jobNeedingOneKit(f: Company) {
  const job = await createJob(f);
  const kitId = `${f.prefix}-kit`;
  const unitId = `${f.prefix}-unit`;
  const lotId = `${f.prefix}-lot`;
  const makeMethod = await f.db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", job.jobId)
    .executeTakeFirstOrThrow();
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("item")
      .values({
        id: kitId,
        readableId: `${f.prefix}-KIT`,
        name: "Station kit",
        type: "Part",
        itemTrackingType: "Batch",
        replenishmentSystem: "Make",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("itemCost")
      .set({ costingMethod: "FIFO", unitCost: 10 })
      .where("itemId", "=", kitId)
      .execute();
    await trx
      .insertInto("trackedEntity")
      .values([
        {
          id: unitId,
          quantity: 1,
          status: "Reserved",
          sourceDocument: "Item",
          sourceDocumentId: f.assemblyId,
          itemId: f.assemblyId,
          companyId: f.companyId,
          createdBy: USER
        },
        {
          id: lotId,
          readableId: `${f.prefix}-KIT-1`,
          quantity: 5,
          status: "Available",
          sourceDocument: "Item",
          sourceDocumentId: kitId,
          itemId: kitId,
          companyId: f.companyId,
          createdBy: USER
        }
      ])
      .execute();
    await trx
      .insertInto("itemLedger")
      .values({
        itemId: kitId,
        trackedEntityId: lotId,
        quantity: 5,
        locationId: f.locationId,
        entryType: "Positive Adjmt.",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  const material = await f.db
    .insertInto("jobMaterial")
    .values({
      jobId: job.jobId,
      jobMakeMethodId: makeMethod.id,
      jobOperationId: job.operationId,
      itemId: kitId,
      itemType: "Part",
      methodType: "Pull from Inventory",
      description: "Station kit",
      quantity: 1,
      estimatedQuantity: 1,
      requiresBatchTracking: true,
      unitOfMeasureCode: "EA",
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { ...job, kitMaterialId: material.id, unitId, lotId };
}

/** A Ready batch-tracked job of `quantity` assemblies, two parts each, and
 *  the lot its operation produces into. */
async function batchJob(f: Company, quantity: number) {
  const job = await createJob(f, "batch");
  const lotId = `${f.prefix}-output`;
  const makeMethod = await f.db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", job.jobId)
    .executeTakeFirstOrThrow();
  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("item")
      .set({ itemTrackingType: "Batch" })
      .where("id", "=", f.assemblyId)
      .execute();
    await trx
      .updateTable("job")
      .set({ status: "Ready", quantity })
      .where("id", "=", job.jobId)
      .execute();
    await trx
      .updateTable("jobMakeMethod")
      .set({ requiresBatchTracking: true })
      .where("id", "=", makeMethod.id)
      .execute();
    await trx
      .updateTable("jobOperation")
      .set({
        status: "Ready",
        operationQuantity: quantity,
        targetQuantity: null
      })
      .where("id", "=", job.operationId)
      .execute();
    await trx
      .updateTable("jobMaterial")
      .set({ estimatedQuantity: 2 * quantity })
      .where("id", "=", job.materialId)
      .execute();
    await trx
      .insertInto("trackedEntity")
      .values({
        id: lotId,
        readableId: `${f.prefix}-LOT-1`,
        quantity,
        status: "Reserved",
        sourceDocument: "Job",
        sourceDocumentId: job.jobId,
        itemId: f.assemblyId,
        attributes: { Job: job.jobId, "Job Make Method": makeMethod.id },
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  return { ...job, lotId };
}

/** Who each write of a completion is recorded against. */
async function authorsOf(f: Company, operationId: string) {
  const quantities = await f.db
    .selectFrom("productionQuantity")
    .select(["createdBy", "notes"])
    .where("jobOperationId", "=", operationId)
    .execute();
  // Everything the backflush took from stock; the seed's receipt is the test's.
  const ledger = await f.db
    .selectFrom("itemLedger")
    .select("createdBy")
    .distinct()
    .where("companyId", "=", f.companyId)
    .where("entryType", "!=", "Positive Adjmt.")
    .execute();
  const operation = await f.db
    .selectFrom("jobOperation")
    .select("updatedBy")
    .where("id", "=", operationId)
    .executeTakeFirstOrThrow();
  return {
    quantities,
    ledger: ledger.map((row) => row.createdBy),
    finishedBy: operation.updatedBy
  };
}

async function operationOf(f: Company, id: string) {
  const row = await f.db
    .selectFrom("jobOperation")
    .select("status")
    .where("id", "=", id)
    .executeTakeFirstOrThrow();
  const produced = await f.db
    .selectFrom("productionQuantity")
    .select((eb) => eb.fn.sum<number>("quantity").as("quantity"))
    .where("jobOperationId", "=", id)
    .executeTakeFirst();
  return { status: row.status, produced: Number(produced?.quantity ?? 0) };
}

describe("an API key", () => {
  test("that names no operator is refused every shop-floor write, which writes nothing", async ({
    db
  }) => {
    const f = await createCompany(db);
    await stockPart(f, 10);
    const job = await createJob(f);
    const stepId = await stepOn(f, job.operationId);
    const ctx = contextFor(f, "apiKey");

    expect(
      await issueJobMaterial(ctx, {
        jobOperationId: job.operationId,
        itemId: f.partId,
        materialId: job.materialId,
        quantity: 1,
        adjustmentType: "Negative Adjmt."
      })
    ).toBeRefused("OperatorRequired");
    expect(
      await issueTrackedJobMaterial(ctx, {
        jobOperationId: job.operationId,
        materialId: job.materialId,
        children: [{ trackedEntityId: `${f.prefix}-lot`, quantity: 1 }]
      })
    ).toBeRefused("OperatorRequired");
    expect(
      await recordJobOperationStep(ctx, {
        jobOperationStepId: stepId,
        value: "Sealed"
      })
    ).toBeRefused("OperatorRequired");
    expect(
      await deleteJobOperationStepRecord(ctx, { id: `${f.prefix}-record` })
    ).toBeRefused("OperatorRequired");
    expect(
      await startOperationTimer(ctx, {
        jobOperationId: job.operationId,
        type: "Labor"
      })
    ).toBeRefused("OperatorRequired");

    expect(await issuedOf(f, job.materialId)).toBe(0);
    expect(await stepRecords(f, stepId)).toEqual([]);
  });

  test("records the work against the active employee it names", async ({
    db
  }) => {
    const f = await createCompany(db);
    const job = await createJob(f);
    const stepId = await stepOn(f, job.operationId);
    const employeeId = await createEmployee(f);
    const ctx = contextFor(f, "apiKey");

    const recorded = await recordJobOperationStep(ctx, {
      jobOperationStepId: stepId,
      value: "Sealed",
      employeeId
    });

    expect(recorded).toBeOk();
    expect(await stepRecords(f, stepId)).toEqual([
      { index: 0, value: "Sealed", createdBy: employeeId }
    ]);
    // The record is the employee's: the key deletes it only in their name.
    const { id } = recorded.unwrap();
    expect(await deleteJobOperationStepRecord(ctx, { id, employeeId })).toBeOk({
      id
    });
  });

  test("records a tracked completion's quantity, backflush and finish against the employee it names", async ({
    db
  }) => {
    const f = await createCompany(db);
    await stockPart(f, 10);
    const job = await batchJob(f, 2);
    const employeeId = await createEmployee(f);

    const done = await completeOperation(contextFor(f, "apiKey"), {
      operationId: job.operationId,
      quantity: 2,
      trackedEntityId: job.lotId,
      notes: "Second shift",
      employeeId
    });

    expect(done.unwrap()).toMatchObject({ done: true });
    expect(await authorsOf(f, job.operationId)).toEqual({
      quantities: [{ createdBy: employeeId, notes: "Second shift" }],
      ledger: [employeeId],
      finishedBy: employeeId
    });
  });

  test("records an untracked completion against the employee it names, or else against its creator", async ({
    db
  }) => {
    const f = await createCompany(db);
    await stockPart(f, 10);
    const job = await createJob(f);
    const employeeId = await createEmployee(f);
    const ctx = contextFor(f, "apiKey");

    expect(
      await completeOperation(ctx, {
        operationId: job.operationId,
        quantity: 1
      })
    ).toBeOk();
    expect(
      await completeOperation(ctx, {
        operationId: job.operationId,
        quantity: 1,
        employeeId
      })
    ).toBeOk();

    const { quantities } = await authorsOf(f, job.operationId);
    expect(quantities.map((row) => row.createdBy).sort()).toEqual(
      [USER, employeeId].sort()
    );
  });

  test("refuses an employee who is inactive or of another company", async ({
    db
  }) => {
    const f = await createCompany(db);
    const other = await createCompany(db);
    const job = await createJob(f);
    const stepId = await stepOn(f, job.operationId);
    const ctx = contextFor(f, "apiKey");

    for (const employeeId of [
      await createEmployee(f, { active: false }),
      await createEmployee(other)
    ]) {
      expect(
        await recordJobOperationStep(ctx, {
          jobOperationStepId: stepId,
          value: "Sealed",
          employeeId
        })
      ).toBeRefused({ category: "notFound" });
    }
    expect(await stepRecords(f, stepId)).toEqual([]);
  });
});

describe("a signed-in operator", () => {
  test("can't complete an untracked operation in another employee's name", async ({
    db
  }) => {
    const f = await createCompany(db);
    await stockPart(f, 10);
    const job = await createJob(f);

    expect(
      await completeOperation(contextFor(f, "operator"), {
        operationId: job.operationId,
        quantity: 1,
        employeeId: await createEmployee(f)
      })
    ).toBeRefused({ category: "validation" });
    expect((await operationOf(f, job.operationId)).produced).toBe(0);
  });

  test("can't link production events to an untracked completion", async ({
    db
  }) => {
    const f = await createCompany(db);
    await stockPart(f, 10);
    const job = await createJob(f);

    expect(
      await completeOperation(contextFor(f, "operator"), {
        operationId: job.operationId,
        quantity: 1,
        laborProductionEventId: `${f.prefix}-event`
      })
    ).toBeRefused({ category: "validation" });
    expect((await operationOf(f, job.operationId)).produced).toBe(0);
  });

  test("can't record work in another employee's name", async ({ db }) => {
    const f = await createCompany(db);
    const job = await createJob(f);
    const stepId = await stepOn(f, job.operationId);

    expect(
      await recordJobOperationStep(contextFor(f, "operator"), {
        jobOperationStepId: stepId,
        value: "Sealed",
        employeeId: await createEmployee(f)
      })
    ).toBeRefused({ category: "validation" });
    expect(await stepRecords(f, stepId)).toEqual([]);
  });
});

describe("issueJobMaterial", () => {
  test("issues an untracked material to the operation for the operator", async ({
    db
  }) => {
    const f = await createCompany(db);
    await stockPart(f, 10);
    const job = await createJob(f);

    const issued = await issueJobMaterial(contextFor(f, "operator"), {
      jobOperationId: job.operationId,
      itemId: f.partId,
      materialId: job.materialId,
      quantity: 2,
      adjustmentType: "Negative Adjmt."
    });

    expect(issued).toBeOk({ jobOperationId: job.operationId });
    expect(await issuedOf(f, job.materialId)).toBe(2);
  });

  // The line was copied before the part became batch tracked.
  test("refuses a batch part whose line still says untracked", async ({
    db
  }) => {
    const f = await createCompany(db);
    await stockPart(f, 10);
    const job = await createJob(f);
    await f.db
      .updateTable("item")
      .set({ itemTrackingType: "Batch" })
      .where("id", "=", f.partId)
      .execute();

    expect(
      await issueJobMaterial(contextFor(f, "operator"), {
        jobOperationId: job.operationId,
        itemId: f.partId,
        materialId: job.materialId,
        quantity: 2,
        adjustmentType: "Negative Adjmt."
      })
    ).toBeRefused({
      message: expect.stringContaining("issue it by batch number")
    });
    expect(await issuedOf(f, job.materialId)).toBe(0);
  });

  test("refuses an operation of another company as not found", async ({
    db
  }) => {
    const f = await createCompany(db);
    const other = await createCompany(db);
    const job = await createJob(other);

    expect(
      await issueJobMaterial(contextFor(f, "operator"), {
        jobOperationId: job.operationId,
        itemId: other.partId,
        materialId: job.materialId,
        quantity: 1,
        adjustmentType: "Negative Adjmt."
      })
    ).toBeRefused({ category: "notFound" });
    expect(await issuedOf(other, job.materialId)).toBe(0);
  });
});

describe("issueTrackedJobMaterial", () => {
  test("refuses a serial part with no unit named while several are open", async ({
    db
  }) => {
    const f = await createCompany(db);
    const floor = await mesFloor(f, { later: false });
    const material = await f.db
      .selectFrom("jobMaterial")
      .select("id")
      .where("jobOperationId", "=", floor.operationId)
      .executeTakeFirstOrThrow();

    expect(
      await issueTrackedJobMaterial(contextFor(f, "operator"), {
        jobOperationId: floor.operationId,
        materialId: material.id,
        children: [{ trackedEntityId: `${f.prefix}-lot`, quantity: 1 }]
      })
    ).toBeRefused("UnitRequired");
    expect(await issuedOf(f, material.id)).toBe(0);
  });

  test("issues a lot into the unit, and refuses an issue past the need until allowed", async ({
    db
  }) => {
    const f = await createCompany(db);
    const job = await jobNeedingOneKit(f);
    const issue = (allowOverIssue?: boolean) =>
      issueTrackedJobMaterial(contextFor(f, "operator"), {
        jobOperationId: job.operationId,
        materialId: job.kitMaterialId,
        parentTrackedEntityId: job.unitId,
        children: [{ trackedEntityId: job.lotId, quantity: 1 }],
        allowOverIssue
      });
    const leftInLot = async () =>
      Number(
        (
          await f.db
            .selectFrom("trackedEntity")
            .select("quantity")
            .where("id", "=", job.lotId)
            .executeTakeFirstOrThrow()
        ).quantity
      );

    expect(await issue()).toBeOk();
    expect([await issuedOf(f, job.kitMaterialId), await leftInLot()]).toEqual([
      1, 4
    ]);

    expect(await issue()).toBeRefused("OverIssue");
    expect([await issuedOf(f, job.kitMaterialId), await leftInLot()]).toEqual([
      1, 4
    ]);

    expect(await issue(true)).toBeOk();
    expect([await issuedOf(f, job.kitMaterialId), await leftInLot()]).toEqual([
      2, 3
    ]);
  });
});

describe("a batch operation", () => {
  test("records each completion on its lot and finishes at its target", async ({
    db
  }) => {
    const f = await createCompany(db);
    await stockPart(f, 10);
    const job = await batchJob(f, 3);
    const ctx = contextFor(f, "operator");
    const complete = (quantity: number, trackedEntityId?: string) =>
      completeOperation(ctx, {
        operationId: job.operationId,
        quantity,
        trackedEntityId
      });

    expect(await complete(2)).toBeRefused("UnitRequired");

    const first = await complete(2, job.lotId);
    expect(first).toBeOk();
    expect(first.unwrap()).toMatchObject({
      done: false,
      trackedEntityId: job.lotId
    });
    expect(await operationOf(f, job.operationId)).toEqual({
      status: "Ready",
      produced: 2
    });
    // Two parts per assembly were backflushed.
    expect(await issuedOf(f, job.materialId)).toBe(4);

    const last = await complete(1, job.lotId);
    expect(last.unwrap()).toMatchObject({ done: true });
    expect(await operationOf(f, job.operationId)).toEqual({
      status: "Done",
      produced: 3
    });
    expect(await issuedOf(f, job.materialId)).toBe(6);
  });
});

describe("a serial operation", () => {
  test("lists its units not yet complete there", async ({ db }) => {
    const f = await createCompany(db);
    const floor = await mesFloor(f, { later: false, done: [1] });

    const open = await getOperationOpenUnits(contextFor(f, "operator"), {
      operationId: floor.operationId
    });

    expect(open).toBeOk();
    const { trackingType, units } = open.unwrap();
    expect(trackingType).toBe("Serial");
    expect(units.map((unit) => unit.id)).toEqual([
      floor.unit(2),
      floor.unit(3)
    ]);
  });

  test("completes one named unit, and refuses none named or one already complete", async ({
    db
  }) => {
    const f = await createCompany(db);
    const floor = await mesFloor(f, { later: false, done: [1] });
    const ctx = contextFor(f, "operator");

    expect(
      await completeOperation(ctx, {
        operationId: floor.operationId,
        quantity: 1
      })
    ).toBeRefused("UnitRequired");
    expect(
      await completeOperation(ctx, {
        operationId: floor.operationId,
        quantity: 1,
        trackedEntityId: floor.unit(1)
      })
    ).toBeRefused("UnitNotOpen");
    expect(
      await completeOperation(ctx, {
        operationId: floor.operationId,
        quantity: 2,
        trackedEntityId: floor.unit(2)
      })
    ).toBeRefused({ category: "validation" });

    const completed = await completeOperation(ctx, {
      operationId: floor.operationId,
      quantity: 1,
      trackedEntityId: floor.unit(2)
    });
    expect(completed).toBeOk();
    expect(completed.unwrap()).toMatchObject({
      done: false,
      trackedEntityId: floor.unit(2)
    });

    const open = await getOperationOpenUnits(ctx, {
      operationId: floor.operationId
    });
    expect(open.unwrap().units.map((unit) => unit.id)).toEqual([floor.unit(3)]);
  });
});

describe("a step record", () => {
  test("is written for the operator, and they can delete it", async ({
    db
  }) => {
    const f = await createCompany(db);
    const job = await createJob(f);
    const stepId = await stepOn(f, job.operationId);
    const ctx = contextFor(f, "operator");

    const recorded = await recordJobOperationStep(ctx, {
      jobOperationStepId: stepId,
      value: "Sealed"
    });

    expect(recorded).toBeOk();
    const { id, index, correction } = recorded.unwrap();
    expect({ index, correction }).toEqual({ index: 0, correction: null });
    expect(await stepRecords(f, stepId)).toEqual([
      { index: 0, value: "Sealed", createdBy: USER }
    ]);

    expect(await deleteJobOperationStepRecord(ctx, { id })).toBeOk({ id });
    expect(await stepRecords(f, stepId)).toEqual([]);
  });

  test("refuses a step of another company as not found", async ({ db }) => {
    const f = await createCompany(db);
    const other = await createCompany(db);
    const job = await createJob(other);
    const stepId = await stepOn(other, job.operationId);

    expect(
      await recordJobOperationStep(contextFor(f, "operator"), {
        jobOperationStepId: stepId,
        value: "Sealed"
      })
    ).toBeRefused({ category: "notFound" });
    expect(await stepRecords(other, stepId)).toEqual([]);
  });
});

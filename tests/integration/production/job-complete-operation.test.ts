// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// `completeOperation` reports a good quantity
// on an untracked operation: the quantity is recorded, the materials are
// backflushed, and the operation is finished once it reaches its target.

import { createServiceContext } from "@carbon/api/service-fn.server";
import {
  createCompany,
  type Company,
  createJob,
  USER,
  seedBatch,
  stampCutover
} from "@tests/helpers/company";
import { stockPart } from "@tests/helpers/documents";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import {
  completeJob,
  completeOperation
} from "~/modules/production/production.server";

const client = getTestServiceRoleClient();

function contextFor(company: Company) {
  return createServiceContext({
    actor: { type: "system", onBehalfOf: USER },
    company: { id: company.companyId, groupId: company.groupId },
    caller: client,
    system: () => client,
    pg: () => company.db,
    kv: () => {
      throw new Error("completeOperation reads no cache");
    }
  });
}

async function readyJob(
  company: Company,
  key: string,
  operationQuantity: number
) {
  const job = await createJob(company, key);
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("job")
      .set({ status: "Ready", quantity: operationQuantity })
      .where("id", "=", job.jobId)
      .execute();
    await trx
      .updateTable("jobOperation")
      .set({ status: "Ready", operationQuantity, targetQuantity: null })
      .where("id", "=", job.operationId)
      .execute();
    // Two of the part per assembly.
    await trx
      .updateTable("jobMaterial")
      .set({ estimatedQuantity: 2 * operationQuantity })
      .where("id", "=", job.materialId)
      .execute();
  });
  return job;
}

async function operation(company: Company, id: string) {
  const row = await company.db
    .selectFrom("jobOperation")
    .select("status")
    .where("id", "=", id)
    .executeTakeFirstOrThrow();
  const produced = await company.db
    .selectFrom("productionQuantity")
    .select((eb) => eb.fn.sum<number>("quantity").as("quantity"))
    .where("jobOperationId", "=", id)
    .executeTakeFirst();
  return { status: row.status, produced: Number(produced?.quantity ?? 0) };
}

async function partOnHand(company: Company) {
  const row = await company.db
    .selectFrom("itemLedger")
    .select((eb) => eb.fn.sum<number>("quantity").as("quantity"))
    .where("companyId", "=", company.companyId)
    .where("itemId", "=", company.partId)
    .executeTakeFirst();
  return Number(row?.quantity ?? 0);
}

describe("completeOperation", () => {
  test("records, backflushes, and finishes the operation at its target", async ({
    db
  }) => {
    const f = await createCompany(db);
    await stockPart(f, 10);
    const job = await readyJob(f, "1", 2);
    const ctx = contextFor(f);

    const first = await completeOperation(ctx, {
      operationId: job.operationId,
      quantity: 1
    });
    expect(first).toBeOk({
      operationId: job.operationId,
      done: false,
      warning: null,
      trackedEntityId: null
    });
    expect(await operation(f, job.operationId)).toEqual({
      status: "Ready",
      produced: 1
    });
    expect(await partOnHand(f)).toBe(8);

    const second = await completeOperation(ctx, {
      operationId: job.operationId,
      quantity: 1
    });
    expect(second).toBeOk();
    expect(second.unwrap().done).toBe(true);
    expect(await operation(f, job.operationId)).toEqual({
      status: "Done",
      produced: 2
    });
    expect(await partOnHand(f)).toBe(6);
  });

  test("refuses a serial-tracked operation without the operator's own sign-in, before recording anything", async ({
    db
  }) => {
    const f = await createCompany(db);
    const job = await readyJob(f, "1", 1);
    await seedBatch(f, (trx) =>
      trx
        .updateTable("jobMakeMethod")
        .set({ requiresSerialTracking: true })
        .where("jobId", "=", job.jobId)
        .execute()
    );

    const result = await completeOperation(contextFor(f), {
      operationId: job.operationId,
      quantity: 1
    });

    expect(result).toBeRefused("OperatorRequired");
    expect(await operation(f, job.operationId)).toEqual({
      status: "Ready",
      produced: 0
    });
  });

  test("refuses a locked job before recording anything", async ({ db }) => {
    const f = await createCompany(db);
    const job = await readyJob(f, "1", 1);
    await seedBatch(f, (trx) =>
      trx
        .updateTable("job")
        .set({ status: "Closed" })
        .where("id", "=", job.jobId)
        .execute()
    );

    const result = await completeOperation(contextFor(f), {
      operationId: job.operationId,
      quantity: 1
    });

    expect(result).toBeRefused({ category: "rule" });
    expect((await operation(f, job.operationId)).produced).toBe(0);
  });

  /** A Ready job whose material is batch tracked and not issued, with the
   *  company's required-scan setting as given. */
  async function unscannedBatchMaterialJob(f: Company, required: boolean) {
    const job = await readyJob(f, "1", 2);
    await seedBatch(f, async (trx) => {
      await trx
        .updateTable("companySettings")
        .set({ requireTrackedMaterialsIssued: required })
        .where("id", "=", f.companyId)
        .execute();
      await trx
        .updateTable("jobMaterial")
        .set({
          requiresBatchTracking: true,
          quantity: 2,
          quantityIssued: 0,
          jobOperationId: job.operationId
        })
        .where("id", "=", job.materialId)
        .execute();
    });
    return job;
  }

  test("refuses, recording nothing, while a tracked material is not issued and the company requires it", async ({
    db
  }) => {
    const f = await createCompany(db);
    await stockPart(f, 10);
    const job = await unscannedBatchMaterialJob(f, true);

    const result = await completeOperation(contextFor(f), {
      operationId: job.operationId,
      quantity: 1
    });

    expect(result).toBeRefused({
      _tag: "ScansRequired",
      message: expect.stringMatching(/^Scan in these parts first:/)
    });
    expect(await operation(f, job.operationId)).toEqual({
      status: "Ready",
      produced: 0
    });
  });

  test("completes when the company does not require tracked materials issued", async ({
    db
  }) => {
    const f = await createCompany(db);
    await stockPart(f, 10);
    const job = await unscannedBatchMaterialJob(f, false);

    const result = await completeOperation(contextFor(f), {
      operationId: job.operationId,
      quantity: 1
    });

    expect(result).toBeOk();
    expect((await operation(f, job.operationId)).produced).toBe(1);
  });

  test("refuses a job-level completion while a tracked material is not issued and the company requires it", async ({
    db
  }) => {
    const f = await createCompany(db);
    await stockPart(f, 10);
    const job = await unscannedBatchMaterialJob(f, true);

    const result = await completeJob(contextFor(f), {
      jobId: job.jobId,
      quantityComplete: 2
    });

    expect(result).toBeRefused({
      message: expect.stringMatching(/^Scan in these parts first:/)
    });
    const row = await f.db
      .selectFrom("job")
      .select(["status", "quantityComplete"])
      .where("id", "=", job.jobId)
      .executeTakeFirstOrThrow();
    expect(row.status).toBe("Ready");
    expect(Number(row.quantityComplete ?? 0)).toBe(0);
  });
});

async function outputCost(company: Company) {
  const row = await company.db
    .selectFrom("itemCost")
    .select("unitCost")
    .where("companyId", "=", company.companyId)
    .where("itemId", "=", company.assemblyId)
    .executeTakeFirstOrThrow();
  return row.unitCost;
}

test.for(["FIFO", "LIFO", "Average"] as const)(
  "Complete Job with no recorded cost keeps the %s unit cost and creates no layer",
  async (costingMethod, { company }) => {
    const { db, companyId, assemblyId } = company;
    await stampCutover(company);
    const job = await readyJob(company, "no-cost", 10);
    await seedBatch(company, async (trx) => {
      await trx
        .deleteFrom("jobMaterial")
        .where("companyId", "=", companyId)
        .where("id", "=", job.materialId)
        .execute();
      await trx
        .updateTable("itemCost")
        .set({ costingMethod, unitCost: 50 })
        .where("companyId", "=", companyId)
        .where("itemId", "=", assemblyId)
        .execute();
    });
    const output = { ...company, partId: assemblyId };
    await stockPart(output, 5);
    expect(await partOnHand(output)).toBe(5);
    expect(await outputCost(company)).toBe(50);

    expect(
      await completeJob(contextFor(company), {
        jobId: job.jobId,
        quantityComplete: 10
      })
    ).toBeOk();
    expect(await partOnHand(output)).toBe(15);
    expect.soft(await outputCost(company)).toBe(50);
    expect(
      await db
        .selectFrom("costLedger")
        .select(["quantity", "cost"])
        .where("companyId", "=", companyId)
        .where("documentType", "=", "Job Receipt")
        .where("documentId", "=", job.jobId)
        .execute()
    ).toEqual([]);
  }
);

test("Average cost keeps the value of stock owed when Complete Job receives ten units for $200", async ({
  company
}) => {
  const { db, companyId, assemblyId, locationId } = company;
  await stampCutover(company);
  // Ten assemblies take two $10 parts each.
  await stockPart(company, 20);
  const job = await readyJob(company, "below-zero", 10);
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("itemCost")
      .set({ costingMethod: "Average", unitCost: 10 })
      .where("companyId", "=", companyId)
      .where("itemId", "=", assemblyId)
      .execute();
    await trx
      .insertInto("itemLedger")
      .values({
        entryType: "Negative Adjmt.",
        itemId: assemblyId,
        quantity: -5,
        locationId,
        companyId,
        createdBy: USER
      })
      .execute();
  });
  const output = { ...company, partId: assemblyId };
  expect(await partOnHand(output)).toBe(-5);
  expect(await outputCost(company)).toBe(10);

  expect(
    await completeJob(contextFor(company), {
      jobId: job.jobId,
      quantityComplete: 10
    })
  ).toBeOk();
  expect(await partOnHand(output)).toBe(5);
  expect(
    await db
      .selectFrom("costLedger")
      .select(["quantity", "cost"])
      .where("companyId", "=", companyId)
      .where("documentType", "=", "Job Receipt")
      .where("documentId", "=", job.jobId)
      .execute()
  ).toEqual([{ quantity: 10, cost: 200 }]);
  // Five units owed at $10 and ten made for $200 leave five worth $150.
  expect(await outputCost(company)).toBe(30);
});

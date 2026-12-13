// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Deleting a production quantity undoes it: the operation reopens below its
// target, the operations its Done released wait again, and a serial unit it
// completed is no longer done at the operation, so MES can complete it again.

import { type Company, USER, seedBatch } from "@tests/helpers/company";
import { stockPart } from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { serialJob } from "@tests/helpers/job-unit-hold";
import { expect, test } from "@tests/helpers/test";
import { issueMaterial } from "~/modules/inventory/inventory.service";
import { deleteProductionQuantity } from "~/modules/production/production.server";
import { invokePosting } from "~/modules/shared/shared.service";

/** A one-unit serial job of two operations; the second waits on the first,
 *  and the first is completed for the unit at the shop floor. */
async function completedFirstOperation(company: Company) {
  await stockPart(company, 20);
  const job = await serialJob(company, 1);
  const unit = `${company.prefix}-unit-1`;
  const next = `${company.prefix}-op-2`;
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("jobOperation")
      .set({ targetQuantity: 1, operationQuantity: 1, status: "In Progress" })
      .where("id", "=", job.operationId)
      .execute();
    await trx
      .insertInto("jobOperation")
      .values({
        id: next,
        jobId: job.jobId,
        jobMakeMethodId: job.makeMethodId,
        processId: `${company.prefix}-process-hold`,
        description: "Inspect",
        targetQuantity: 1,
        operationQuantity: 1,
        status: "Waiting",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("jobOperationDependency")
      .values({
        jobId: job.jobId,
        operationId: next,
        dependsOnId: job.operationId,
        companyId: company.companyId
      })
      .execute();
  });

  const completed = await invokePosting(
    handlesOf(company.ctx),
    "issue",
    {
      type: "jobOperationSerialComplete",
      jobOperationId: job.operationId,
      trackedEntityId: unit,
      quantity: 1
    },
    issueMaterial
  );
  expect(completed.error).toBeNull();

  const quantity = await company.db
    .selectFrom("productionQuantity")
    .select("id")
    .where("jobOperationId", "=", job.operationId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();

  return { ...job, unit, next, productionQuantityId: quantity.id };
}

const operations = (company: Company, ids: string[]) =>
  company.db
    .selectFrom("jobOperation")
    .select(["id", "status", "quantityComplete"])
    .where("id", "in", ids)
    .where("companyId", "=", company.companyId)
    .orderBy("id")
    .execute();

const completionsOf = (company: Company, unit: string, operationId: string) =>
  company.db
    .selectFrom("trackedActivity as activity")
    .innerJoin(
      "trackedActivityOutput as output",
      "output.trackedActivityId",
      "activity.id"
    )
    .select("activity.id")
    .where("output.trackedEntityId", "=", unit)
    .where("activity.sourceDocumentId", "=", operationId)
    .where("activity.type", "=", "Complete")
    .where("activity.companyId", "=", company.companyId)
    .execute();

const attributesOf = async (company: Company, unit: string) =>
  (
    await company.db
      .selectFrom("trackedEntity")
      .select("attributes")
      .where("id", "=", unit)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ).attributes as Record<string, unknown>;

test("deleting a serial unit's good quantity reopens the operation, re-waits the next one and clears the unit's completion", async ({
  company
}) => {
  const job = await completedFirstOperation(company);
  // The completion closed the first operation and released the second.
  expect(await operations(company, [job.operationId, job.next])).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: job.operationId, status: "Done" }),
      expect.objectContaining({ id: job.next, status: "Ready" })
    ])
  );
  expect(await attributesOf(company, job.unit)).toHaveProperty(
    `Operation ${job.operationId}`
  );
  expect(await completionsOf(company, job.unit, job.operationId)).toHaveLength(
    1
  );

  const deleted = await deleteProductionQuantity(company.service, {
    productionQuantityId: job.productionQuantityId
  });

  expect(deleted).toBeOk();
  expect(await operations(company, [job.operationId, job.next])).toEqual(
    expect.arrayContaining([
      {
        id: job.operationId,
        status: "In Progress",
        quantityComplete: 0
      },
      { id: job.next, status: "Waiting", quantityComplete: 0 }
    ])
  );
  const attributes = await attributesOf(company, job.unit);
  expect(attributes).not.toHaveProperty(`Operation ${job.operationId}`);
  expect(attributes).toHaveProperty("Job", job.jobId);
  expect(await completionsOf(company, job.unit, job.operationId)).toEqual([]);
});

test("a locked job refuses the delete and keeps the quantity and the unit's completion", async ({
  company
}) => {
  const job = await completedFirstOperation(company);
  await seedBatch(company, (trx) =>
    trx
      .updateTable("job")
      .set({ status: "Completed" })
      .where("id", "=", job.jobId)
      .execute()
  );

  const deleted = await deleteProductionQuantity(company.service, {
    productionQuantityId: job.productionQuantityId
  });

  expect(deleted).toBeRefused({
    message: expect.stringMatching(/locked job/i)
  });
  const kept = await company.db
    .selectFrom("productionQuantity")
    .select("id")
    .where("id", "=", job.productionQuantityId)
    .execute();
  expect(kept).toHaveLength(1);
  expect(await attributesOf(company, job.unit)).toHaveProperty(
    `Operation ${job.operationId}`
  );
});

test("a unit already received to inventory refuses the delete", async ({
  company
}) => {
  const job = await completedFirstOperation(company);
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("job")
      .set({ quantityReceivedToInventory: 1 })
      .where("id", "=", job.jobId)
      .execute();
    await trx
      .insertInto("itemLedger")
      .values({
        itemId: company.assemblyId,
        quantity: 1,
        entryType: "Assembly Output",
        documentType: "Job Receipt",
        documentId: job.jobId,
        trackedEntityId: job.unit,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });

  const deleted = await deleteProductionQuantity(company.service, {
    productionQuantityId: job.productionQuantityId
  });

  expect(deleted).toBeRefused({
    message: expect.stringMatching(/already received/i)
  });
  expect(await completionsOf(company, job.unit, job.operationId)).toHaveLength(
    1
  );
});

test("an unknown production quantity is not found", async ({ company }) => {
  const deleted = await deleteProductionQuantity(company.service, {
    productionQuantityId: "no-such-quantity"
  });

  expect(deleted).toBeRefused({
    message: expect.stringMatching(/could not be found/i)
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { sql } from "kysely";
import { batchOperation } from "~/modules/production/production.service";
import { invokePosting } from "~/modules/shared/shared.service";
import {
  type Company,
  createJob,
  createWorkCenter,
  seedBatch,
  USER
} from "./company";
import { handlesOf } from "./handles";
import { seedLot } from "./lot-stock";
import { createBin } from "./picking";

/**
 * An active batch of two jobs, 4 and 2 of a batch-tracked assembly, each
 * needing 2 of a batch part per assembly: 8 and 4. A lot of 20 of the part is
 * on the shelf. Each job receives into its own bin.
 */
export async function createActiveBatch(company: Company) {
  const shelf = await createBin(company, "shelf");
  const workCenterId = await createWorkCenter(company);
  const batchId = `${company.prefix}-batch`;
  await seedBatch(company, (trx) =>
    trx
      .updateTable("item")
      .set({ itemTrackingType: "Batch" })
      .where("id", "in", [company.partId, company.assemblyId])
      .execute()
  );
  const memberJob = async (key: string, quantity: number) => {
    const bin = await createBin(company, `bin-${key}`);
    const job = await createJob(company, key, quantity);
    return { ...job, bin, quantity, outputLot: `${job.jobId}-output` };
  };
  const first = await memberJob("1", 4);
  const second = await memberJob("2", 2);
  await seedBatch(company, async (trx) => {
    const processId = `${company.prefix}-process-1`;
    await trx
      .insertInto("jobOperationBatch")
      .values({
        id: batchId,
        readableId: "BAT-1",
        processId,
        workCenterId,
        locationId: company.locationId,
        status: "Active",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    for (const job of [first, second]) {
      await trx
        .updateTable("job")
        .set({ status: "In Progress", storageUnitId: job.bin })
        .where("id", "=", job.jobId)
        .execute();
      await trx
        .updateTable("jobOperation")
        .set({
          processId,
          workCenterId,
          jobOperationBatchId: batchId,
          operationQuantity: job.quantity,
          targetQuantity: job.quantity
        })
        .where("id", "=", job.operationId)
        .execute();
      await trx
        .updateTable("jobMaterial")
        .set({
          estimatedQuantity: 2 * job.quantity,
          requiresBatchTracking: true
        })
        .where("id", "=", job.materialId)
        .execute();
      const method = await trx
        .updateTable("jobMakeMethod")
        .set({ requiresBatchTracking: true })
        .where("jobId", "=", job.jobId)
        .returning("id")
        .executeTakeFirstOrThrow();
      // The one lot the job produces into, with an id the tests can name.
      await trx
        .deleteFrom("trackedEntity")
        .where(sql<boolean>`attributes ->> 'Job Make Method' = ${method.id}`)
        .execute();
      await trx
        .insertInto("trackedEntity")
        .values({
          id: job.outputLot,
          quantity: job.quantity,
          status: "Reserved",
          sourceDocument: "Job",
          sourceDocumentId: job.jobId,
          itemId: company.assemblyId,
          attributes: { Job: job.jobId, "Job Make Method": method.id },
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    }
  });
  const partLot = `${company.prefix}-part-lot`;
  await seedLot(company.db, {
    id: partLot,
    readableId: "LOT-1",
    itemId: company.partId,
    companyId: company.companyId,
    createdBy: USER,
    stock: [
      { locationId: company.locationId, storageUnitId: shelf, quantity: 20 }
    ]
  });
  return { batchId, shelf, workCenterId, partLot, first, second };
}

export type ActiveBatch = Awaited<ReturnType<typeof createActiveBatch>>;

/** Completes the run, every job in full, into the lots A-1 and A-2. */
export const completeActiveBatch = (
  company: Company,
  { batchId, first, second }: ActiveBatch
) =>
  invokePosting(
    handlesOf(company.ctx),
    "batch-operations",
    {
      type: "complete",
      batchId,
      members: [
        {
          jobOperationId: first.operationId,
          quantity: first.quantity,
          trackedEntityId: first.outputLot,
          batchNumber: "A-1"
        },
        {
          jobOperationId: second.operationId,
          quantity: second.quantity,
          trackedEntityId: second.outputLot,
          batchNumber: "A-2"
        }
      ]
    },
    batchOperation
  );

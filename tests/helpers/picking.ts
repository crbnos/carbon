// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { issueMaterial } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";
import { type Company, createJob, seedBatch, unwrap, USER } from "./company";
import { testId } from "./database";
import { handlesOf } from "./handles";

/** A bin at the company's location. */
export async function createBin(f: Company, name: string): Promise<string> {
  const id = `${f.prefix}-${name}`;
  await seedBatch(f, (trx) =>
    trx
      .insertInto("storageUnit")
      .values({
        id,
        name,
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );
  return id;
}

/**
 * A picking list that stages a job's material from the bin `from` to the bin
 * `to`, one line for each of `quantities`. Nothing is picked yet.
 */
export async function createPickingList(
  f: Company,
  job: { jobId: string; operationId: string; materialId: string },
  {
    itemId = f.partId,
    status = "In Progress",
    quantities,
    from,
    to
  }: {
    itemId?: string;
    status?: "Draft" | "In Progress";
    quantities: number[];
    from: string | null;
    to: string;
  }
) {
  const pickingListId = `${job.jobId}-pick`;
  const lineIds = quantities.map((_, index) => `${pickingListId}-${index}`);
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("pickingList")
      .values({
        id: pickingListId,
        pickingListId,
        status,
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("pickingListLine")
      .values(
        quantities.map((quantityToPick, index) => ({
          id: lineIds[index],
          pickingListId,
          jobId: job.jobId,
          jobMaterialId: job.materialId,
          jobOperationId: job.operationId,
          itemId,
          quantityToPick,
          storageUnitId: from,
          toStorageUnitId: to,
          companyId: f.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  return { pickingListId, lineIds };
}

/**
 * Makes the company's part Batch or Serial tracked, then a Ready job for
 * `quantity` assemblies that needs `material` of it at its one operation.
 */
export async function createTrackedMaterialJob(
  f: Company,
  tracking: "Batch" | "Serial",
  { quantity = 1, material }: { quantity?: number; material: number }
) {
  await seedBatch(f, (trx) =>
    trx
      .updateTable("item")
      .set({ itemTrackingType: tracking })
      .where("id", "=", f.partId)
      .where("companyId", "=", f.companyId)
      .execute()
  );
  const job = await createJob(f, "1", quantity);
  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("job")
      .set({ status: "Ready" })
      .where("id", "=", job.jobId)
      .execute();
    await trx
      .updateTable("jobMaterial")
      .set({
        quantity: material / quantity,
        estimatedQuantity: material,
        requiresBatchTracking: tracking === "Batch",
        requiresSerialTracking: tracking === "Serial"
      })
      .where("id", "=", job.materialId)
      .execute();
  });
  return job;
}

/** An operation of the job that starts once its first one is done. */
export async function addNextOperation(
  f: Company,
  job: { jobId: string; operationId: string }
): Promise<string> {
  const first = await f.db
    .selectFrom("jobOperation")
    .select(["jobMakeMethodId", "processId", "targetQuantity"])
    .where("id", "=", job.operationId)
    .executeTakeFirstOrThrow();
  const next = await f.db
    .insertInto("jobOperation")
    .values({
      ...first,
      jobId: job.jobId,
      order: 2,
      description: "Inspect",
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await f.db
    .insertInto("jobOperationDependency")
    .values({
      operationId: next.id,
      dependsOnId: job.operationId,
      jobId: job.jobId,
      companyId: f.companyId
    })
    .execute();
  return next.id;
}

/**
 * Issues `quantity` of a lot or serial to a job's material, into an output
 * unit of the job that does not exist yet.
 */
export async function issueLot(
  f: Company,
  job: { materialId: string },
  lotId: string,
  quantity: number
) {
  const unitId = testId();
  await seedBatch(f, (trx) =>
    trx
      .insertInto("trackedEntity")
      .values({
        id: unitId,
        quantity: 1,
        status: "Reserved",
        sourceDocument: "Item",
        sourceDocumentId: f.assemblyId,
        itemId: f.assemblyId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "issue",
      {
        type: "trackedEntitiesToOperation",
        materialId: job.materialId,
        parentTrackedEntityId: unitId,
        children: [{ trackedEntityId: lotId, quantity }]
      },
      issueMaterial
    )
  );
  return unitId;
}

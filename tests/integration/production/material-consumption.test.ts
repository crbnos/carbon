// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The method editor's `materialConsumption` (`packages/lib/src/production/consumption.ts`)
// says which material lines the floor draws without a scan. This pins
// `isBackflushed` to the job completion's SQL backflush
// (`backflush_job_materials`): it issues exactly those lines.

import { isBackflushed } from "@packages/lib/src/production/consumption";
import {
  type Company,
  createJob,
  seedBatch,
  unwrap,
  USER
} from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { postInventoryAdjustment } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

async function jobWithEveryConsumption(company: Company) {
  const job = await createJob(company);
  const batchId = `${company.prefix}-batch-part`;
  const nonInventoryId = `${company.prefix}-non-inventory-part`;
  const toolId = `${company.prefix}-tool`;
  // The job makes the fixture's assembly, so the made line is another item.
  const madeId = `${company.prefix}-subassembly`;

  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-inventory-adjustment",
      {
        adjustmentType: "Positive Adjmt.",
        itemId: company.partId,
        locationId: company.locationId,
        quantity: 10
      },
      postInventoryAdjustment
    )
  );

  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("item")
      .values(
        (
          [
            [madeId, "Part", "Inventory", "Make"],
            [batchId, "Part", "Batch", "Buy"],
            [nonInventoryId, "Part", "Non-Inventory", "Buy"],
            [toolId, "Tool", "Inventory", "Buy"]
          ] as const
        ).map(([id, type, itemTrackingType, replenishmentSystem]) => ({
          id,
          readableId: id.toUpperCase(),
          name: id,
          type,
          itemTrackingType,
          replenishmentSystem,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
    const pulled = await trx
      .selectFrom("jobMaterial")
      .select(["jobMakeMethodId", "jobOperationId"])
      .where("id", "=", job.materialId)
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("jobMaterial")
      .values(
        (
          [
            [madeId, "Part", "Make to Order", false],
            [batchId, "Part", "Pull from Inventory", true],
            [nonInventoryId, "Part", "Pull from Inventory", false],
            [toolId, "Tool", "Pull from Inventory", false]
          ] as const
        ).map(([itemId, itemType, methodType, requiresBatchTracking]) => ({
          jobId: job.jobId,
          jobMakeMethodId: pulled.jobMakeMethodId,
          jobOperationId: pulled.jobOperationId,
          itemId,
          itemType,
          methodType,
          requiresBatchTracking,
          description: itemId,
          quantity: 2,
          estimatedQuantity: 2,
          unitOfMeasureCode: "EA",
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  return { job, ids: { madeId, batchId, nonInventoryId, toolId } };
}

test("the completion backflush issues exactly the lines materialConsumption calls backflushed", async ({
  company,
  db
}) => {
  const { job, ids } = await jobWithEveryConsumption(company);

  await sql`SELECT backflush_job_materials(${job.jobId}, 1, ${company.companyId}, ${USER})`.execute(
    db
  );

  const lines = await company.db
    .selectFrom("jobMaterial")
    .innerJoin("item", "item.id", "jobMaterial.itemId")
    .select([
      "jobMaterial.itemId",
      "item.itemTrackingType",
      "jobMaterial.itemType",
      "jobMaterial.methodType",
      "jobMaterial.kit",
      "jobMaterial.storageUnitId",
      "jobMaterial.jobOperationId",
      "jobMaterial.quantityIssued"
    ])
    .where("jobMaterial.jobId", "=", job.jobId)
    .where("jobMaterial.companyId", "=", company.companyId)
    .execute();
  expect(lines).toHaveLength(5);

  const verdicts = Object.fromEntries(
    lines.map((line) => [
      line.itemId,
      {
        issued: Number(line.quantityIssued ?? 0) > 0,
        backflushed: isBackflushed({
          itemType: line.itemType,
          methodType: line.methodType,
          itemTrackingType: line.itemTrackingType,
          kit: line.kit,
          storageUnitIds: line.storageUnitId ? [line.storageUnitId] : [],
          operationId: line.jobOperationId
        })
      }
    ])
  );
  for (const verdict of Object.values(verdicts)) {
    expect(verdict.issued).toBe(verdict.backflushed);
  }
  const issued = (itemId: string) => verdicts[itemId]?.issued;
  expect(issued(company.partId)).toBe(true);
  expect(issued(ids.nonInventoryId)).toBe(true);
  // Nobody scanned the Batch line; the made and Tool lines are never issued.
  expect(issued(ids.batchId)).toBe(false);
  expect(issued(ids.madeId)).toBe(false);
  expect(issued(ids.toolId)).toBe(false);
});

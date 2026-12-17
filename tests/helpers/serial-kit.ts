// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Company, seedBatch, USER } from "./company";
import { serialJob } from "./job-unit-hold";

/** A serial job of `quantity` units with a kit it needs at its first operation. */
export async function jobNeedingKit(f: Company, quantity: number) {
  const job = await serialJob(f, quantity);
  const kitItemId = `${f.prefix}-serial-kit`;
  const kitId = `${f.prefix}-kit-1`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("item")
      .values({
        id: kitItemId,
        readableId: `${f.prefix}-SKIT`,
        name: "Serial kit",
        type: "Part",
        itemTrackingType: "Serial",
        replenishmentSystem: "Buy",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("itemCost")
      .set({ costingMethod: "Average", unitCost: 10 })
      .where("itemId", "=", kitItemId)
      .where("companyId", "=", f.companyId)
      .execute();
    await trx
      .insertInto("jobMaterial")
      .values({
        jobId: job.jobId,
        jobMakeMethodId: job.makeMethodId,
        jobOperationId: job.operationId,
        itemId: kitItemId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        description: "Serial kit",
        quantity: 1,
        estimatedQuantity: 1,
        requiresSerialTracking: true,
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("trackedEntity")
      .values({
        id: kitId,
        readableId: "KIT-1",
        quantity: 1,
        status: "Available",
        sourceDocument: "Item",
        sourceDocumentId: kitItemId,
        itemId: kitItemId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("itemLedger")
      .values({
        itemId: kitItemId,
        trackedEntityId: kitId,
        quantity: 1,
        locationId: f.locationId,
        entryType: "Positive Adjmt.",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  return { ...job, kitItemId, kitId };
}

export async function materialIdOf(f: Company, jobId: string, itemId: string) {
  const row = await f.db
    .selectFrom("jobMaterial")
    .select("id")
    .where("jobId", "=", jobId)
    .where("itemId", "=", itemId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  return row.id;
}

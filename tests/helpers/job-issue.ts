// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type Company, createJob, seedBatch, USER } from "./company";
import { seedLot } from "./lot-stock";

type Tracking = "Inventory" | "Batch" | "Serial";
type JobStatus = "Ready" | "Completed";

/**
 * A job `J-<key>` that needs five of `RM-100-<key>` at its operation. An
 * untracked item has `onHand` on the shelf; a batch item has no stock until
 * `addLot`.
 */
export async function jobIssueScenario(
  f: Company,
  shelfId: string,
  key: string,
  {
    tracking = "Inventory",
    status = "Ready",
    onHand = 10
  }: { tracking?: Tracking; status?: JobStatus; onHand?: number } = {}
) {
  const itemId = `${f.prefix}-rm-${key}`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("item")
      .values({
        id: itemId,
        readableId: `RM-100-${key}`,
        name: "Resin",
        type: "Part",
        itemTrackingType: tracking,
        replenishmentSystem: "Buy",
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    if (tracking === "Batch") {
      await trx
        .insertInto("pickMethod")
        .values({
          itemId,
          locationId: f.locationId,
          sortMethod: "FEFO",
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
    }
    if (tracking === "Inventory" && onHand > 0) {
      await trx
        .insertInto("itemLedger")
        .values({
          entryType: "Positive Adjmt.",
          documentType: "Inventory Receipt",
          itemId,
          locationId: f.locationId,
          storageUnitId: shelfId,
          quantity: onHand,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
    }
  });

  const job = await createJob(f, key);
  await f.db
    .updateTable("job")
    .set({ status })
    .where("id", "=", job.jobId)
    .where("companyId", "=", f.companyId)
    .execute();
  const makeMethod = await f.db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", job.jobId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();

  /** A line of five of the item at `operationId`. */
  const addLine = (operationId: string) =>
    f.db
      .insertInto("jobMaterial")
      .values({
        jobId: job.jobId,
        jobMakeMethodId: makeMethod.id,
        jobOperationId: operationId,
        itemId,
        itemType: "Part",
        methodType: "Pull from Inventory",
        description: "Resin",
        quantity: 5,
        estimatedQuantity: 5,
        requiresBatchTracking: tracking === "Batch",
        requiresSerialTracking: tracking === "Serial",
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
  const line = await addLine(job.operationId);

  /** A lot of the item on the shelf. */
  const addLot = async (
    name: string,
    quantity: number,
    expirationDate: string
  ) => {
    const id = `${f.prefix}-${key}-${name}`;
    await seedLot(f.db, {
      id,
      readableId: name,
      itemId,
      companyId: f.companyId,
      createdBy: USER,
      stock: [{ locationId: f.locationId, storageUnitId: shelfId, quantity }]
    });
    await f.db
      .updateTable("trackedEntity")
      .set({ expirationDate })
      .where("id", "=", id)
      .where("companyId", "=", f.companyId)
      .execute();
  };

  /** What the job consumed of the item, by batch number (`-` untracked). */
  const consumed = async () => {
    const rows = await f.db
      .selectFrom("itemLedger as il")
      .leftJoin("trackedEntity as te", (join) =>
        join
          .onRef("te.id", "=", "il.trackedEntityId")
          .onRef("te.companyId", "=", "il.companyId")
      )
      .select(["te.readableId"])
      .select((eb) => eb.fn.sum<string>("il.quantity").as("quantity"))
      .where("il.companyId", "=", f.companyId)
      .where("il.itemId", "=", itemId)
      .where("il.entryType", "=", "Consumption")
      .groupBy("te.readableId")
      .orderBy("te.readableId")
      .execute();
    return Object.fromEntries(
      rows.map((row) => [row.readableId ?? "-", Number(row.quantity)])
    );
  };

  const quantityIssued = async () =>
    Number(
      (
        await f.db
          .selectFrom("jobMaterial")
          .select("quantityIssued")
          .where("jobId", "=", job.jobId)
          .where("itemId", "=", itemId)
          .where("companyId", "=", f.companyId)
          .execute()
      ).reduce((sum, row) => sum + Number(row.quantityIssued ?? 0), 0)
    );

  return {
    itemId,
    jobId: job.jobId,
    job,
    line,
    makeMethodId: makeMethod.id,
    addLine,
    addOperation: () => {
      return f.db
        .insertInto("jobOperation")
        .values({
          jobId: job.jobId,
          jobMakeMethodId: makeMethod.id,
          processId: `${f.prefix}-process-${key}`,
          description: "Pack",
          companyId: f.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
    },
    addLot,
    consumed,
    quantityIssued
  };
}

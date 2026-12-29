// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createJob, USER, seedBatch } from "@tests/helpers/company";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { calculateCOGS } from "~/modules/shared/shared.service";

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

// One FIFO layer of 5 at 10 each. A TypeScript consumer (calculateCOGS, which
// every shipment, adjustment and issue calls) relieves all 5 and holds its
// transaction; the job's backflush then needs 2 of the item. However the two
// interleave, the layer gives at most its 5.
test("the job's backflush does not relieve a FIFO layer a concurrent consumer emptied", async ({
  company,
  connect,
  db
}) => {
  const consumer = await connect();
  const backflusher = await connect();
  const monitor = await connect();
  const held = signal();
  const release = signal();
  let consuming: Promise<void> | undefined;
  let backflushing: Promise<unknown> | undefined;
  try {
    const item = `${company.prefix}-fifo`;
    const bin = `${company.prefix}-bin`;
    let layerId = "";
    await seedBatch(company, async (trx) => {
      await trx
        .insertInto("item")
        .values({
          id: item,
          readableId: `${company.prefix}-FIFO`,
          name: "fifo material",
          type: "Part",
          itemTrackingType: "Inventory",
          replenishmentSystem: "Buy",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      // An item insert may already have created its cost row.
      await trx.deleteFrom("itemCost").where("itemId", "=", item).execute();
      await trx
        .insertInto("itemCost")
        .values({
          itemId: item,
          costingMethod: "FIFO",
          unitCost: 10,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("storageUnit")
        .values({
          id: bin,
          name: "Bin",
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("itemLedger")
        .values({
          entryType: "Positive Adjmt.",
          documentType: "Inventory Receipt",
          itemId: item,
          locationId: company.locationId,
          storageUnitId: bin,
          quantity: 5,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      const layer = await trx
        .insertInto("costLedger")
        .values({
          itemLedgerType: "Purchase",
          costLedgerType: "Direct Cost",
          adjustment: false,
          itemId: item,
          quantity: 5,
          cost: 50,
          remainingQuantity: 5,
          postingDate: "2026-01-01",
          companyId: company.companyId
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      layerId = layer.id;
    });
    const job = await createJob(company, "layer-race");
    await db
      .updateTable("jobMaterial")
      .set({ itemId: item, storageUnitId: bin })
      .where("id", "=", job.materialId)
      .where("companyId", "=", company.companyId)
      .execute();

    const consumerPid = await backendPid(consumer);
    const backflushPid = await backendPid(backflusher);

    consuming = consumer.transaction().execute(async (trx) => {
      await calculateCOGS(trx, {
        itemId: item,
        quantity: 5,
        companyId: company.companyId
      });
      held.resolve();
      await release.promise;
    });
    void consuming.catch(() => {});
    await Promise.race([held.promise, consuming]);

    const backflush =
      sql`SELECT backflush_job_materials(${job.jobId}, 1, ${company.companyId}, ${USER})`.execute(
        backflusher
      );
    backflushing = backflush;
    void backflush.catch(() => {});
    await waitUntilBlocked(monitor, consumerPid, backflushPid);

    release.resolve();
    await consuming;
    await backflush;

    const layer = await db
      .selectFrom("costLedger")
      .select("remainingQuantity")
      .where("id", "=", layerId)
      .executeTakeFirstOrThrow();
    expect(Number(layer.remainingQuantity)).toBe(0);
  } finally {
    release.resolve();
    await consuming?.catch(() => {});
    await backflushing?.catch(() => {});
  }
});

test("concurrent partial and final completions with backflushed materials leave zero uncovered output units", async ({
  company,
  connect,
  db
}) => {
  const connA = await connect();
  const connB = await connect();
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("itemLedger")
      .values({
        entryType: "Positive Adjmt.",
        documentType: "Inventory Receipt",
        itemId: company.partId,
        locationId: company.locationId,
        quantity: 20,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("costLedger")
      .values({
        itemLedgerType: "Purchase",
        costLedgerType: "Direct Cost",
        adjustment: false,
        itemId: company.partId,
        quantity: 20,
        cost: 200,
        remainingQuantity: 20,
        postingDate: "2026-01-01",
        companyId: company.companyId
      })
      .execute();
  });

  const job = await createJob(company, "concurrent-bf", 4);
  // 2 parts per assembly × 4 assemblies = 8 parts ($80) to backflush.
  await db
    .updateTable("jobMaterial")
    .set({ estimatedQuantity: 8 })
    .where("id", "=", job.materialId)
    .where("companyId", "=", company.companyId)
    .execute();
  const settled = await Promise.allSettled([
    sql`
      SELECT complete_job_to_inventory(
        ${job.jobId}, 2, NULL, ${company.locationId}, ${company.companyId}, ${USER}
      )
    `.execute(connA),
    sql`
      SELECT complete_job_to_inventory(
        ${job.jobId}, 4, NULL, ${company.locationId}, ${company.companyId}, ${USER}
      )
    `.execute(connB)
  ]);
  // The cumulative-4 completion always succeeds; if it took the job lock first,
  // the cumulative-2 call is refused for being below the 4 already received.
  expect(settled[1]!.status).toBe("fulfilled");
  if (settled[0]!.status === "rejected") {
    expect(String(settled[0]!.reason)).toMatch(
      /cannot be lower than the 4 already received/
    );
  }

  const receivedQty = await db
    .selectFrom("itemLedger")
    .select((eb) => eb.fn.sum<number>("quantity").as("qty"))
    .where("companyId", "=", company.companyId)
    .where("documentType", "=", "Job Receipt")
    .where("documentId", "=", job.jobId)
    .executeTakeFirstOrThrow();
  const outputLayers = await db
    .selectFrom("costLedger")
    .select(["quantity", "cost"])
    .where("companyId", "=", company.companyId)
    .where("documentType", "=", "Job Receipt")
    .where("documentId", "=", job.jobId)
    .where("itemLedgerType", "=", "Output")
    .where("costLedgerType", "=", "Direct Cost")
    .where("adjustment", "=", false)
    .execute();
  const wip = await db
    .selectFrom("journalLine")
    .select((eb) => eb.fn.sum<number>("amount").as("balance"))
    .where("companyId", "=", company.companyId)
    .where("accountId", "=", company.account("wip"))
    .executeTakeFirstOrThrow();

  expect(Number(receivedQty.qty)).toBe(4);
  expect(outputLayers.reduce((s, r) => s + Number(r.quantity), 0)).toBe(4);
  expect(outputLayers.reduce((s, r) => s + Number(r.cost), 0)).toBe(80);
  expect(Number(wip.balance ?? 0)).toBe(0);
});

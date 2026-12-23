// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Releasing a rework job issues its units from stock into its WIP, in the
// transaction that sets it Ready: a unit no longer in stock leaves the job
// unreleased.

import { type Company, seedBatch, USER } from "@tests/helpers/company";
import { insertReworkJob, reworkStock } from "@tests/helpers/rework";
import { expect, test } from "@tests/helpers/test";
import * as production from "~/modules/production/production.server";

const JOBS = { "production.jobs": "all" } as const;

async function withUnits(
  f: Company,
  jobId: string,
  units: {
    itemId: string;
    trackedEntityId?: string;
    storageUnitId: string;
    quantity: number;
    nonConformanceItemId?: string;
  }[]
) {
  await seedBatch(f, (trx) =>
    trx
      .insertInto("jobReworkUnit")
      .values(
        units.map((unit) => ({
          jobId,
          locationId: f.locationId,
          companyId: f.companyId,
          createdBy: USER,
          ...unit
        }))
      )
      .execute()
  );
}

const release = (
  ctx: Parameters<typeof production.releaseCheckedJobs>[0],
  jobId: string
) =>
  production.releaseCheckedJobs(ctx, {
    jobIds: [jobId],
    purchaseOrdersBySupplierId: {}
  });

const statusOf = async (f: Company, jobId: string) =>
  (
    await f.db
      .selectFrom("job")
      .select("status")
      .where("id", "=", jobId)
      .executeTakeFirstOrThrow()
  ).status;

test("releasing a rework job issues each unit at its cost into WIP", async ({
  as,
  company: f
}) => {
  const stock = await reworkStock(f);
  const jobId = await insertReworkJob(f, stock.serialItemId, "rel", 2);
  await withUnits(f, jobId, [
    {
      itemId: stock.serialItemId,
      trackedEntityId: stock.serial1,
      storageUnitId: stock.bin,
      quantity: 1
    },
    {
      itemId: stock.serialItemId,
      trackedEntityId: stock.serial2,
      storageUnitId: stock.bin,
      quantity: 1
    }
  ]);

  const result = (await release(as.employee(JOBS), jobId)).unwrap();
  expect(result?.failure).toBeNull();
  expect(await statusOf(f, jobId)).toBe("Ready");

  const units = await f.db
    .selectFrom("jobReworkUnit")
    .select(["trackedEntityId", "quantityIssued", "issuedUnitCost"])
    .where("jobId", "=", jobId)
    .orderBy("trackedEntityId")
    .execute();
  expect(
    units.map((u) => [
      u.trackedEntityId,
      Number(u.quantityIssued),
      Number(u.issuedUnitCost)
    ])
  ).toEqual([
    [stock.serial1, 1, 100],
    [stock.serial2, 1, 100]
  ]);
  const entities = await f.db
    .selectFrom("trackedEntity")
    .select(["id", "status"])
    .where("id", "in", [stock.serial1, stock.serial2])
    .orderBy("id")
    .execute();
  expect(entities.map((e) => e.status)).toEqual(["Consumed", "Consumed"]);

  const consumed = await f.db
    .selectFrom("itemLedger")
    .select(["trackedEntityId", "quantity", "storageUnitId"])
    .where("documentId", "=", jobId)
    .where("entryType", "=", "Consumption")
    .orderBy("trackedEntityId")
    .execute();
  expect(
    consumed.map((r) => [
      r.trackedEntityId,
      Number(r.quantity),
      r.storageUnitId
    ])
  ).toEqual([
    [stock.serial1, -1, stock.bin],
    [stock.serial2, -1, stock.bin]
  ]);
  const costs = await f.db
    .selectFrom("costLedger")
    .select(["trackedEntityId", "cost"])
    .where("documentId", "=", jobId)
    .where("itemLedgerType", "=", "Consumption")
    .orderBy("trackedEntityId")
    .execute();
  expect(costs.map((r) => [r.trackedEntityId, Number(r.cost)])).toEqual([
    [stock.serial1, -100],
    [stock.serial2, -100]
  ]);
  const activity = await f.db
    .selectFrom("trackedActivity as a")
    .innerJoin("trackedActivityInput as i", "i.trackedActivityId", "a.id")
    .select(["a.type", "i.trackedEntityId"])
    .where("a.sourceDocumentId", "=", jobId)
    .orderBy("i.trackedEntityId")
    .execute();
  expect(activity).toEqual([
    { type: "Rework", trackedEntityId: stock.serial1 },
    { type: "Rework", trackedEntityId: stock.serial2 }
  ]);
  // DR WIP, CR inventory: the job's journal moves 200 of value.
  const lines = await f.db
    .selectFrom("journalLine")
    .select(["amount"])
    .where("documentId", "=", jobId)
    .execute();
  expect(lines.map((l) => Number(l.amount)).sort((a, b) => a - b)).toEqual([
    -100, -100, 100, 100
  ]);
});

test("a part of a lot is split off and issued, and the rest stays in stock", async ({
  as,
  company: f
}) => {
  const stock = await reworkStock(f);
  const jobId = await insertReworkJob(f, stock.batchItemId, "lot", 10);
  await withUnits(f, jobId, [
    {
      itemId: stock.batchItemId,
      trackedEntityId: stock.lot,
      storageUnitId: stock.bin,
      quantity: 10
    }
  ]);

  expect(
    (await release(as.employee(JOBS), jobId)).unwrap()?.failure
  ).toBeNull();

  const unit = await f.db
    .selectFrom("jobReworkUnit")
    .select(["trackedEntityId", "quantityIssued"])
    .where("jobId", "=", jobId)
    .executeTakeFirstOrThrow();
  expect(unit.trackedEntityId).not.toBe(stock.lot);
  const lots = await f.db
    .selectFrom("trackedEntity")
    .select(["id", "readableId", "quantity", "status"])
    .where("id", "in", [stock.lot, unit.trackedEntityId!])
    .execute();
  const byId = new Map(lots.map((l) => [l.id, l]));
  expect(Number(byId.get(stock.lot)!.quantity)).toBe(40);
  expect(byId.get(stock.lot)!.status).toBe("Available");
  expect(Number(byId.get(unit.trackedEntityId!)!.quantity)).toBe(10);
  expect(byId.get(unit.trackedEntityId!)!.status).toBe("Consumed");
  expect(byId.get(unit.trackedEntityId!)!.readableId).toBe(
    byId.get(stock.lot)!.readableId
  );
});

test("a release with a unit no longer in stock is refused, and the job stays Planned", async ({
  as,
  company: f
}) => {
  const stock = await reworkStock(f);
  const jobId = await insertReworkJob(f, stock.untrackedItemId, "gone", 4);
  await withUnits(f, jobId, [
    { itemId: stock.untrackedItemId, storageUnitId: stock.bin, quantity: 4 }
  ]);
  // Eight of the ten leave the bin before the release.
  await seedBatch(f, (trx) =>
    trx
      .insertInto("itemLedger")
      .values({
        postingDate: f.today,
        entryType: "Negative Adjmt.",
        itemId: stock.untrackedItemId,
        locationId: f.locationId,
        storageUnitId: stock.bin,
        quantity: -8,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute()
  );

  const result = (await release(as.employee(JOBS), jobId)).unwrap();
  expect(result?.failure?.message).toBe(
    `${stock.untrackedItemId.toUpperCase()} is not in stock`
  );
  expect(await statusOf(f, jobId)).toBe("Planned");
  const issued = await f.db
    .selectFrom("itemLedger")
    .select("id")
    .where("documentId", "=", jobId)
    .execute();
  expect(issued).toEqual([]);
});

test("a unit on hold for its NCR line issues; one on hold for another reason is refused", async ({
  as,
  company: f
}) => {
  const stock = await reworkStock(f);
  const ncrId = `${f.prefix}-ncr`;
  const lineId = `${f.prefix}-ncr-line`;
  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("trackedEntity")
      .set({ status: "On Hold" })
      .where("id", "in", [stock.serial1, stock.serial2])
      .execute();
    await trx
      .insertInto("nonConformanceType")
      .values({
        id: `${f.prefix}-ncr-type`,
        name: "Damage",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("nonConformance")
      .values({
        id: ncrId,
        nonConformanceId: `NCR-${f.prefix}`,
        name: "Bent fan",
        source: "Internal",
        locationId: f.locationId,
        openDate: f.today,
        nonConformanceTypeId: `${f.prefix}-ncr-type`,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("nonConformanceItem")
      .values({
        id: lineId,
        nonConformanceId: ncrId,
        itemId: stock.serialItemId,
        quantity: 1,
        disposition: "Rework",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("nonConformanceTrackedEntity")
      .values({
        nonConformanceId: ncrId,
        trackedEntityId: stock.serial1,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });

  const held = await insertReworkJob(f, stock.serialItemId, "ncr", 1);
  await withUnits(f, held, [
    {
      itemId: stock.serialItemId,
      trackedEntityId: stock.serial1,
      storageUnitId: stock.bin,
      quantity: 1,
      nonConformanceItemId: lineId
    }
  ]);
  expect((await release(as.employee(JOBS), held)).unwrap()?.failure).toBeNull();
  expect(await statusOf(f, held)).toBe("Ready");

  const other = await insertReworkJob(f, stock.serialItemId, "hold", 1);
  await withUnits(f, other, [
    {
      itemId: stock.serialItemId,
      trackedEntityId: stock.serial2,
      storageUnitId: stock.bin,
      quantity: 1
    }
  ]);
  const refused = (await release(as.employee(JOBS), other)).unwrap();
  expect(refused?.failure?.message).toBe(
    `${f.prefix}-SN-2 is On Hold and cannot be reworked`
  );
  expect(await statusOf(f, other)).toBe("Planned");
});

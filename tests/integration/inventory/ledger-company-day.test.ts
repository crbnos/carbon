// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Every ledger row a posting writes is dated the company's day, not the
// database's. `postingDate` defaults to CURRENT_DATE, which is UTC's: a posting
// that leaves it out is a day off for part of every day.

import { today } from "@internationalized/date";
import {
  type Company,
  createJob,
  USER,
  unwrap,
  seedBatch
} from "@tests/helpers/company";
import {
  receiveFromPurchaseOrder,
  shipSalesOrder,
  stockPart
} from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { seedLot } from "@tests/helpers/lot-stock";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { issueMaterial } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";

// A place whose day is not UTC's: UTC+14 from 10:00 UTC, UTC−11 until 11:00.
const TIME_ZONE =
  today("Pacific/Kiritimati").compare(today("UTC")) === 0
    ? "Pacific/Niue"
    : "Pacific/Kiritimati";

/** A company there, with 20 of the part on hand. */
async function companyThere(company: Company) {
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("company")
      .set({ timezone: TIME_ZONE })
      .where("id", "=", company.companyId)
      .execute();
    await trx
      .updateTable("location")
      .set({ timezone: TIME_ZONE })
      .where("companyId", "=", company.companyId)
      .execute();
  });
  await stockPart(company, 20);
}

/** The day each ledger row of the company is dated, per ledger and document.
 *  Rows written before `act` are left out. */
async function datesOf(f: Company, act: () => Promise<unknown>) {
  const rows = async () =>
    (
      await sql<{ id: string; row: string; date: string }>`
        SELECT id, concat('itemLedger ', "documentType") AS row, "postingDate"::text AS date
          FROM "itemLedger" WHERE "companyId" = ${f.companyId}
        UNION ALL
        SELECT id, concat('costLedger ', "documentType"), "postingDate"::text
          FROM "costLedger" WHERE "companyId" = ${f.companyId}
        UNION ALL
        SELECT id, concat('journal ', "sourceType"), "postingDate"::text
          FROM "journal" WHERE "companyId" = ${f.companyId}`.execute(f.db)
    ).rows;
  const before = new Set((await rows()).map(({ id }) => id));
  await act();
  const written = (await rows()).filter(({ id }) => !before.has(id));
  return Object.fromEntries(
    Object.entries(Object.groupBy(written, ({ row }) => row)).map(
      ([row, group]) => [row, [...new Set(group?.map(({ date }) => date))]]
    )
  );
}

const issue = async (f: Company, input: Parameters<typeof issueMaterial>[1]) =>
  unwrap(await invokePosting(handlesOf(f.ctx), "issue", input, issueMaterial));

async function dispatch(f: Company) {
  const { id } = await f.db
    .insertInto("maintenanceDispatch")
    .values({
      maintenanceDispatchId: "MD-1",
      status: "Open",
      source: "Reactive",
      severity: "Support Required",
      locationId: f.locationId,
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return id;
}

async function serviceJob(f: Company) {
  const { id } = await f.db
    .insertInto("serviceJob")
    .values({
      serviceJobId: "SJ-1",
      status: "In Progress",
      coverage: "Billable",
      billingMethod: "Time and Materials",
      customerId: f.customerId,
      locationId: f.locationId,
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return id;
}

/** A lot of 5 of a batch-tracked part. */
async function lot(f: Company) {
  const itemId = `${f.prefix}-kit`;
  const id = `${f.prefix}-lot`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("item")
      .values({
        id: itemId,
        readableId: `${f.prefix}-KIT`,
        name: "Kit",
        type: "Part",
        itemTrackingType: "Batch",
        replenishmentSystem: "Buy",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("itemCost")
      .set({ costingMethod: "Average", unitCost: 10 })
      .where("itemId", "=", itemId)
      .execute();
  });
  await seedLot(f.db, {
    id,
    readableId: "LOT-1",
    itemId,
    companyId: f.companyId,
    createdBy: USER,
    stock: [{ locationId: f.locationId, storageUnitId: null, quantity: 5 }]
  });
  return { itemId, id };
}

/** A job's operation, the unit it makes and a lot it takes from. */
async function trackedOperation(f: Company) {
  const { itemId, id: lotId } = await lot(f);
  const job = await createJob(f);
  const makeMethod = await f.db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", job.jobId)
    .executeTakeFirstOrThrow();
  const material = await f.db
    .insertInto("jobMaterial")
    .values({
      jobId: job.jobId,
      jobMakeMethodId: makeMethod.id,
      jobOperationId: job.operationId,
      itemId,
      itemType: "Part",
      methodType: "Pull from Inventory",
      description: "Kit",
      quantity: 5,
      estimatedQuantity: 5,
      requiresBatchTracking: true,
      unitOfMeasureCode: "EA",
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const unitId = `${f.prefix}-unit`;
  await f.db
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
    .execute();
  return { materialId: material.id, unitId, lotId };
}

/** Each posting: what it needs first, and what it does. */
const POSTINGS: Record<
  string,
  (f: Company) => Promise<() => Promise<unknown>>
> = {
  "an adjustment": async (f) => () => stockPart(f, 1),
  "a receipt": async (f) => () => receiveFromPurchaseOrder(f),
  "a shipment": async (f) => () => shipSalesOrder(f),
  "an operation's backflush": async (f) => {
    const job = await createJob(f);
    return () =>
      issue(f, { type: "jobOperation", id: job.operationId, quantity: 1 });
  },
  "a part issued to an operation": async (f) => {
    const job = await createJob(f);
    return () =>
      issue(f, {
        type: "partToOperation",
        id: job.operationId,
        itemId: f.partId,
        materialId: job.materialId,
        quantity: 1,
        adjustmentType: "Negative Adjmt."
      });
  },
  "a lot issued to an operation": async (f) => {
    const { materialId, unitId, lotId } = await trackedOperation(f);
    return () =>
      issue(f, {
        type: "trackedEntitiesToOperation",
        materialId,
        parentTrackedEntityId: unitId,
        children: [{ trackedEntityId: lotId, quantity: 5 }]
      });
  },
  "a job's completion": async (f) => {
    const job = await createJob(f);
    return () =>
      sql`SELECT complete_job_to_inventory(${job.jobId}, ${1}::numeric, ${null}, ${f.locationId}, ${f.companyId}, ${USER})`.execute(
        f.db
      );
  },
  "a part issued to maintenance": async (f) => {
    const maintenanceDispatchId = await dispatch(f);
    return () =>
      issue(f, {
        type: "maintenanceDispatchInventory",
        maintenanceDispatchId,
        itemId: f.partId,
        unitOfMeasureCode: "EA",
        quantity: 1
      });
  },
  "a lot issued to maintenance": async (f) => {
    const { itemId, id } = await lot(f);
    const maintenanceDispatchId = await dispatch(f);
    return () =>
      issue(f, {
        type: "maintenanceDispatchTrackedEntities",
        maintenanceDispatchId,
        itemId,
        unitOfMeasureCode: "EA",
        children: [{ trackedEntityId: id, quantity: 5 }]
      });
  },
  "a part issued to a service job": async (f) => {
    const serviceJobId = await serviceJob(f);
    return () =>
      issue(f, {
        type: "serviceJobInventory",
        serviceJobId,
        itemId: f.partId,
        unitOfMeasureCode: "EA",
        quantity: 1
      });
  },
  "a lot issued to a service job": async (f) => {
    const { itemId, id } = await lot(f);
    const serviceJobId = await serviceJob(f);
    return () =>
      issue(f, {
        type: "serviceJobTrackedEntities",
        serviceJobId,
        itemId,
        unitOfMeasureCode: "EA",
        children: [{ trackedEntityId: id, quantity: 5 }]
      });
  }
};

test.for(Object.entries(POSTINGS))(
  "%s is dated the company's day",
  async ([, posting], { company }) => {
    await companyThere(company);
    const act = await posting(company);

    const dates = await datesOf(company, act);

    const ledgers = Object.keys(dates);
    expect(ledgers.some((row) => row.startsWith("itemLedger"))).toBe(true);
    expect(dates).toEqual(
      Object.fromEntries(
        ledgers.map((row) => [row, [today(TIME_ZONE).toString()]])
      )
    );
  }
);

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { issueMaterial } from "~/modules/inventory/inventory.service";
import { invokePosting } from "~/modules/shared/shared.service";
import {} from "../../../helpers/database";
import { handlesOf } from "../../../helpers/handles";
import {
  type ServiceCompany,
  createServiceCompany
} from "../../../helpers/service-job";
import { expect, test } from "../../../helpers/test";

/** The journal lines of the job's parts, as [account, amount], newest last. */
async function partLines(f: ServiceCompany, serviceJobId: string) {
  const lines = await f.db
    .selectFrom("journalLine")
    .innerJoin("journal", "journal.id", "journalLine.journalId")
    .select([
      "journalLine.accountId",
      "journalLine.amount",
      "journal.journalEntryId"
    ])
    .where("journalLine.companyId", "=", f.companyId)
    .where("journalLine.documentType", "=", "Service Job Consumption")
    .where("journalLine.documentId", "=", serviceJobId)
    .orderBy("journal.journalEntryId")
    .orderBy("journalLine.amount", "desc")
    .execute();
  return lines.map((line) => [line.accountId, Number(line.amount)]);
}

test("a part issued to a Billable job costs Cost of Service and relieves inventory", async ({
  db
}) => {
  const company = await createServiceCompany(db);
  const { itemId, locationId } = await company.addStockedItem("gasket", {
    quantity: 5,
    unitCost: 70
  });
  const job = await company.addJob({ locationId, coverage: "Billable" });

  const issued = await company.issue({
    type: "serviceJobInventory",
    serviceJobId: job.id,
    itemId,
    unitOfMeasureCode: "EA",
    quantity: 1
  });
  expect(issued.error).toBeNull();

  expect(await partLines(company, job.id)).toEqual([
    [company.account("cost-of-service"), 70],
    [company.account("inventory"), -70]
  ]);

  const part = await db
    .selectFrom("serviceJobItem")
    .select(["lineType", "quantity", "unitCost"])
    .where("serviceJobId", "=", job.id)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(part.lineType).toBe("Part");
  expect(Number(part.quantity)).toBe(1);
  expect(Number(part.unitCost)).toBe(70);

  const ledger = await db
    .selectFrom("itemLedger")
    .select(["quantity", "documentType"])
    .where("documentId", "=", job.id)
    .where("companyId", "=", company.companyId)
    .execute();
  expect(ledger.map((row) => [row.documentType, Number(row.quantity)])).toEqual(
    [["Service Job Consumption", -1]]
  );
});

test("a part issued to a Warranty job costs warranty", async ({ db }) => {
  const company = await createServiceCompany(db);
  const { itemId, locationId } = await company.addStockedItem("seal", {
    quantity: 5,
    unitCost: 70
  });
  const job = await company.addJob({ locationId, coverage: "Warranty" });

  const issued = await company.issue({
    type: "serviceJobInventory",
    serviceJobId: job.id,
    itemId,
    unitOfMeasureCode: "EA",
    quantity: 2
  });
  expect(issued.error).toBeNull();

  expect(await partLines(company, job.id)).toEqual([
    [company.account("warranty"), 140],
    [company.account("inventory"), -140]
  ]);
});

test("returning a part reverses it at the issued cost and removes the line", async ({
  db
}) => {
  const company = await createServiceCompany(db);
  const { itemId, locationId } = await company.addStockedItem("valve", {
    quantity: 5,
    unitCost: 70
  });
  const job = await company.addJob({ locationId, coverage: "Billable" });

  const issued = await company.issue({
    type: "serviceJobInventory",
    serviceJobId: job.id,
    itemId,
    unitOfMeasureCode: "EA",
    quantity: 2
  });
  expect(issued.error).toBeNull();
  const serviceJobItemId = issued.data?.serviceJobItemId as string;

  // The item's cost moves before the return: the return still books at
  // what the job was charged.
  await db
    .updateTable("itemCost")
    .set({ unitCost: 999 })
    .where("itemId", "=", itemId)
    .execute();

  const partial = await company.issue({
    type: "serviceJobUnconsume",
    serviceJobItemId,
    quantity: 1
  });
  expect(partial.error).toBeNull();
  const line = await db
    .selectFrom("serviceJobItem")
    .select(["quantity"])
    .where("id", "=", serviceJobItemId)
    .executeTakeFirstOrThrow();
  expect(Number(line.quantity)).toBe(1);

  const rest = await company.issue({
    type: "serviceJobUnconsume",
    serviceJobItemId
  });
  expect(rest.error).toBeNull();

  expect(await partLines(company, job.id)).toEqual([
    [company.account("cost-of-service"), 140],
    [company.account("inventory"), -140],
    [company.account("inventory"), 70],
    [company.account("cost-of-service"), -70],
    [company.account("inventory"), 70],
    [company.account("cost-of-service"), -70]
  ]);
  const remaining = await db
    .selectFrom("serviceJobItem")
    .select(["id"])
    .where("serviceJobId", "=", job.id)
    .execute();
  expect(remaining).toEqual([]);

  const onHand = await db
    .selectFrom("itemLedger")
    .select((eb) => eb.fn.sum<number>("quantity").as("quantity"))
    .where("itemId", "=", itemId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(Number(onHand.quantity)).toBe(5);
});

test("a Completed job takes no parts", async ({ db }) => {
  const company = await createServiceCompany(db);
  const { itemId, locationId } = await company.addStockedItem("bolt", {
    quantity: 5,
    unitCost: 70
  });
  const job = await company.addJob({ locationId, status: "Completed" });

  const issued = await company.issue({
    type: "serviceJobInventory",
    serviceJobId: job.id,
    itemId,
    unitOfMeasureCode: "EA",
    quantity: 1
  });
  expect(issued.error?.message).toMatch(/This job is closed/);

  const parts = await db
    .selectFrom("serviceJobItem")
    .select(["id"])
    .where("serviceJobId", "=", job.id)
    .execute();
  expect(parts).toEqual([]);
});

test("a serial part is issued by its serial and returned to Available", async ({
  db
}) => {
  const company = await createServiceCompany(db);
  const { itemId, locationId } = await company.addStockedItem("module", {
    quantity: 0,
    unitCost: 70
  });
  const trackedEntityId = `${company.prefix}-serial-1`;
  await db
    .updateTable("item")
    .set({ itemTrackingType: "Serial" })
    .where("id", "=", itemId)
    .execute();
  await db
    .insertInto("trackedEntity")
    .values({
      id: trackedEntityId,
      readableId: "SN-1",
      quantity: 1,
      sourceDocument: "Item",
      sourceDocumentId: itemId,
      itemId,
      companyId: company.companyId,
      createdBy: "system"
    })
    .execute();
  await db
    .insertInto("itemLedger")
    .values({
      postingDate: "2026-01-01",
      entryType: "Positive Adjmt.",
      itemId,
      locationId,
      quantity: 1,
      trackedEntityId,
      companyId: company.companyId,
      createdBy: "system"
    })
    .execute();
  await db
    .insertInto("costLedger")
    .values({
      itemLedgerType: "Positive Adjmt.",
      costLedgerType: "Direct Cost",
      adjustment: false,
      itemId,
      quantity: 1,
      cost: 70,
      remainingQuantity: 1,
      trackedEntityId,
      postingDate: "2026-01-01",
      companyId: company.companyId
    })
    .execute();
  const job = await company.addJob({ locationId, coverage: "Billable" });

  const issued = await company.issue({
    type: "serviceJobTrackedEntities",
    serviceJobId: job.id,
    itemId,
    unitOfMeasureCode: "EA",
    children: [{ trackedEntityId, quantity: 1 }]
  });
  expect(issued.error).toBeNull();
  const serviceJobItemId = issued.data?.serviceJobItemId as string;
  const part = await db
    .selectFrom("serviceJobItem")
    .select(["unitCost"])
    .where("id", "=", serviceJobItemId)
    .executeTakeFirstOrThrow();
  expect(Number(part.unitCost)).toBe(70);

  const returned = await company.issue({
    type: "serviceJobUnconsume",
    serviceJobItemId
  });
  expect(returned.error).toBeNull();

  expect(await partLines(company, job.id)).toEqual([
    [company.account("cost-of-service"), 70],
    [company.account("inventory"), -70],
    [company.account("inventory"), 70],
    [company.account("cost-of-service"), -70]
  ]);
  const entity = await db
    .selectFrom("trackedEntity")
    .select(["status"])
    .where("id", "=", trackedEntityId)
    .executeTakeFirstOrThrow();
  expect(entity.status).toBe("Available");
});

test("two partial returns of one part at the same time leave the line at what is still issued", async ({
  connect,
  db
}) => {
  const company = await createServiceCompany(db);
  const { itemId, locationId } = await company.addStockedItem("seal", {
    quantity: 5,
    unitCost: 70
  });
  const job = await company.addJob({ locationId, coverage: "Billable" });
  const issued = await company.issue({
    type: "serviceJobInventory",
    serviceJobId: job.id,
    itemId,
    unitOfMeasureCode: "EA",
    quantity: 2
  });
  expect(issued.error).toBeNull();
  const serviceJobItemId = issued.data?.serviceJobItemId as string;

  // Hold the job's row lock while both returns start, so each one reads
  // the line before the other has changed it.
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  let locked: () => void = () => {};
  const isLocked = new Promise<void>((resolve) => {
    locked = resolve;
  });
  const holder = company.db.transaction().execute(async (trx) => {
    await trx
      .selectFrom("serviceJob")
      .select("id")
      .where("id", "=", job.id)
      .forUpdate()
      .execute();
    locked();
    await held;
  });
  await isLocked;
  // The fixture's pool has one connection: each return gets its own.
  const connections = await Promise.all([connect(), connect()]);
  let results: { error: unknown }[];
  const returns = Promise.all(
    connections.map((db) =>
      invokePosting(
        handlesOf({
          db,
          companyId: company.companyId,
          userId: company.ctx.userId
        }),
        "issue",
        { type: "serviceJobUnconsume", serviceJobItemId, quantity: 1 },
        issueMaterial
      )
    )
  );
  await new Promise((resolve) => setTimeout(resolve, 1000));
  release();
  await holder;
  results = await returns;
  expect(results.map((result) => result.error)).toEqual([null, null]);

  // Both units are back: the line is gone, not left at a stale 1.
  const remaining = await company.db
    .selectFrom("serviceJobItem")
    .select(["id", "quantity"])
    .where("serviceJobId", "=", job.id)
    .execute();
  expect(remaining).toEqual([]);
  const onHand = await company.db
    .selectFrom("itemLedger")
    .select((eb) => eb.fn.sum<number>("quantity").as("quantity"))
    .where("itemId", "=", itemId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(Number(onHand.quantity)).toBe(5);
});

test("returning one of two serials of a part reverses that serial's own cost", async ({
  db
}) => {
  const company = await createServiceCompany(db);
  const { itemId, locationId } = await company.addStockedItem("module", {
    quantity: 0,
    unitCost: 70
  });
  await db
    .updateTable("item")
    .set({ itemTrackingType: "Serial" })
    .where("id", "=", itemId)
    .execute();
  const serials = [
    { id: `${company.prefix}-serial-a`, readableId: "SN-A", cost: 70 },
    { id: `${company.prefix}-serial-b`, readableId: "SN-B", cost: 100 }
  ];
  await db
    .insertInto("trackedEntity")
    .values(
      serials.map((serial) => ({
        id: serial.id,
        readableId: serial.readableId,
        quantity: 1,
        sourceDocument: "Item",
        sourceDocumentId: itemId,
        itemId,
        companyId: company.companyId,
        createdBy: "system"
      }))
    )
    .execute();
  await db
    .insertInto("itemLedger")
    .values(
      serials.map((serial) => ({
        postingDate: "2026-01-01",
        entryType: "Positive Adjmt." as const,
        itemId,
        locationId,
        quantity: 1,
        trackedEntityId: serial.id,
        companyId: company.companyId,
        createdBy: "system"
      }))
    )
    .execute();
  await db
    .insertInto("costLedger")
    .values(
      serials.map((serial) => ({
        itemLedgerType: "Positive Adjmt." as const,
        costLedgerType: "Direct Cost" as const,
        adjustment: false,
        itemId,
        quantity: 1,
        cost: serial.cost,
        remainingQuantity: 1,
        trackedEntityId: serial.id,
        postingDate: "2026-01-01",
        companyId: company.companyId
      }))
    )
    .execute();
  const job = await company.addJob({ locationId, coverage: "Billable" });

  const issue = (trackedEntityId: string) =>
    company.issue({
      type: "serviceJobTrackedEntities",
      serviceJobId: job.id,
      itemId,
      unitOfMeasureCode: "EA",
      children: [{ trackedEntityId, quantity: 1 }]
    });
  const a = await issue(serials[0]!.id);
  expect(a.error).toBeNull();
  const b = await issue(serials[1]!.id);
  expect(b.error).toBeNull();

  const returnedB = await company.issue({
    type: "serviceJobUnconsume",
    serviceJobItemId: b.data?.serviceJobItemId as string
  });
  expect(returnedB.error).toBeNull();
  const returnedA = await company.issue({
    type: "serviceJobUnconsume",
    serviceJobItemId: a.data?.serviceJobItemId as string
  });
  expect(returnedA.error).toBeNull();

  const reversals = await db
    .selectFrom("costLedger")
    .select(["trackedEntityId", "cost"])
    .where("companyId", "=", company.companyId)
    .where("documentType", "=", "Service Job Consumption")
    .where("documentId", "=", job.id)
    .where("quantity", ">", 0)
    .orderBy("cost", "desc")
    .execute();
  expect(
    reversals.map((row) => [row.trackedEntityId, Number(row.cost)])
  ).toEqual([
    [serials[1]!.id, 100],
    [serials[0]!.id, 70]
  ]);
});

test("a part with no bin is taken from the bins that hold it, and goes back to them", async ({
  db
}) => {
  const company = await createServiceCompany(db);
  const { itemId, locationId } = await company.addStockedItem("filter", {
    quantity: 7,
    unitCost: 10
  });
  const [binA, binB] = ["a", "b"].map(
    (key) => `${company.prefix}-filter-${key}`
  );
  const user = (
    await db
      .selectFrom("itemLedger")
      .select("createdBy")
      .where("itemId", "=", itemId)
      .executeTakeFirstOrThrow()
  ).createdBy;
  await db
    .insertInto("storageUnit")
    .values(
      [binA, binB].map((id) => ({
        id,
        name: id,
        locationId,
        companyId: company.companyId,
        createdBy: user
      }))
    )
    .execute();
  // The stock moves out of no storage unit: 2 to A and 5 to B.
  await db
    .insertInto("itemLedger")
    .values(
      [
        { storageUnitId: null, quantity: -7 },
        { storageUnitId: binA, quantity: 2 },
        { storageUnitId: binB, quantity: 5 }
      ].map((row) => ({
        ...row,
        itemId,
        locationId,
        entryType: "Transfer" as const,
        companyId: company.companyId,
        createdBy: user
      }))
    )
    .execute();
  const job = await company.addJob({ locationId, coverage: "Billable" });

  const issued = await company.issue({
    type: "serviceJobInventory",
    serviceJobId: job.id,
    itemId,
    unitOfMeasureCode: "EA",
    quantity: 6
  });
  expect(issued.error).toBeNull();

  const stock = async () => {
    const rows = await db
      .selectFrom("itemLedger")
      .select([
        "storageUnitId",
        (eb) => eb.fn.sum<number>("quantity").as("quantity")
      ])
      .where("itemId", "=", itemId)
      .where("companyId", "=", company.companyId)
      .groupBy("storageUnitId")
      .execute();
    return Object.fromEntries(
      rows.map((row) => [row.storageUnitId ?? "none", Number(row.quantity)])
    );
  };
  // Fullest first: all 5 from B, then 1 from A. No storage unit stays 0.
  expect(await stock()).toEqual({ none: 0, [binA]: 1, [binB]: 0 });

  const returned = await company.issue({
    type: "serviceJobUnconsume",
    serviceJobItemId: issued.data?.serviceJobItemId as string
  });
  expect(returned.error).toBeNull();
  expect(await stock()).toEqual({ none: 0, [binA]: 2, [binB]: 5 });
});

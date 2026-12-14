// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { seedBatch } from "@tests/helpers/company";
import { PROJECT_TEST_USER } from "@tests/helpers/project";
import { createServiceCompany } from "@tests/helpers/service-job";
import { expect, test } from "@tests/helpers/test";
import { SERVICE_JOB_UNIT_LEFT_ERROR } from "~/modules/service/service.service";

/** The ids of the job's 'Service Job' journals. */
async function serviceJobJournals(
  f: Awaited<ReturnType<typeof createServiceCompany>>,
  serviceJobId: string
) {
  const rows = await f.db
    .selectFrom("journalLine")
    .select("journalId")
    .distinct()
    .where("documentType", "=", "Service Job")
    .where("documentId", "=", serviceJobId)
    .execute();
  return rows.map((row) => row.journalId);
}

test("completing a job posts only the time not yet posted, and reopening posts nothing", async ({
  db
}) => {
  const company = await createServiceCompany(db);
  const { locationId } = await company.addStockedItem("unit", {
    quantity: 1,
    unitCost: 10
  });
  const job = await company.addJob({ locationId, coverage: "Billable" });
  await company.addTime(job.id, { hours: 1 });
  const posted = await company.postServiceJob({
    action: "post-time",
    serviceJobId: job.id
  });
  expect(posted.error).toBeNull();
  expect(await serviceJobJournals(company, job.id)).toHaveLength(1);

  // An entry whose post-after-write failed: Complete catches it up.
  await company.addTime(job.id, { hours: 0.5 });
  const completed = await company.postServiceJob({
    action: "complete",
    serviceJobId: job.id,
    signedByName: "Pat Customer"
  });
  expect(completed.error).toBeNull();
  const journalId = completed.data?.journalId as string;
  expect(await company.journalLines(journalId)).toEqual([
    [company.account("cost-of-service"), 20],
    [company.account("labor-absorption"), -20]
  ]);
  const journal = await db
    .selectFrom("journal")
    .select(["sourceType", "status"])
    .where("id", "=", journalId)
    .executeTakeFirstOrThrow();
  expect(journal).toEqual({ sourceType: "Service Job", status: "Posted" });
  expect(await serviceJobJournals(company, job.id)).toHaveLength(2);

  const header = await db
    .selectFrom("serviceJob")
    .select(["status", "signedByName"])
    .where("id", "=", job.id)
    .executeTakeFirstOrThrow();
  expect(header).toEqual({
    status: "Completed",
    signedByName: "Pat Customer"
  });

  const reopened = await company.postServiceJob({
    action: "reopen",
    serviceJobId: job.id
  });
  expect(reopened.error).toBeNull();
  expect(reopened.data?.journalId).toBeNull();
  expect(await serviceJobJournals(company, job.id)).toHaveLength(2);
  const after = await db
    .selectFrom("serviceJob")
    .select(["status", "completedAt"])
    .where("id", "=", job.id)
    .executeTakeFirstOrThrow();
  expect(after).toEqual({ status: "In Progress", completedAt: null });
  // Each entry keeps the rate it posted at.
  const costed = await db
    .selectFrom("serviceJobTime")
    .select(["unitCost"])
    .where("serviceJobId", "=", job.id)
    .execute();
  expect(costed.map((row) => Number(row.unitCost))).toEqual([40, 40]);

  // Completing again with nothing new writes no journal.
  const again = await company.postServiceJob({
    action: "complete",
    serviceJobId: job.id
  });
  expect(again.error).toBeNull();
  expect(again.data?.journalId).toBeNull();
  expect(await serviceJobJournals(company, job.id)).toHaveLength(2);
});

test("a Warranty job posts its time to warranty", async ({ db }) => {
  const company = await createServiceCompany(db);
  const { locationId } = await company.addStockedItem("unit", {
    quantity: 1,
    unitCost: 10
  });
  const job = await company.addJob({ locationId, coverage: "Warranty" });
  await company.addTime(job.id, { hours: 2 });

  const completed = await company.postServiceJob({
    action: "complete",
    serviceJobId: job.id
  });
  expect(completed.error).toBeNull();
  expect(
    await company.journalLines(completed.data?.journalId as string)
  ).toEqual([
    [company.account("warranty"), 80],
    [company.account("labor-absorption"), -80]
  ]);
});

test("a job that becomes Billable bills the time logged under Warranty", async ({
  db
}) => {
  const company = await createServiceCompany(db);
  const { locationId } = await company.addStockedItem("pump", {
    quantity: 1,
    unitCost: 70
  });
  const job = await company.addJob({ locationId, coverage: "Warranty" });
  const time = await company.addTime(job.id, { hours: 3 });
  await db
    .updateTable("serviceJobTime")
    .set({ billable: false })
    .where("id", "=", time.id)
    .execute();

  const changed = await company.postServiceJob({
    action: "set-coverage",
    serviceJobId: job.id,
    coverage: "Billable"
  });
  expect(changed.error).toBeNull();

  const row = await db
    .selectFrom("serviceJobTime")
    .select("billable")
    .where("id", "=", time.id)
    .executeTakeFirstOrThrow();
  expect(row.billable).toBe(true);
});

test("a coverage change reclasses the parts already issued", async ({ db }) => {
  const company = await createServiceCompany(db);
  const { itemId, locationId } = await company.addStockedItem("pump", {
    quantity: 5,
    unitCost: 70
  });
  const job = await company.addJob({ locationId, coverage: "Warranty" });
  const issued = await company.issue({
    type: "serviceJobInventory",
    serviceJobId: job.id,
    itemId,
    unitOfMeasureCode: "EA",
    quantity: 1
  });
  expect(issued.error).toBeNull();

  const changed = await company.postServiceJob({
    action: "set-coverage",
    serviceJobId: job.id,
    coverage: "Billable"
  });
  expect(changed.error).toBeNull();
  expect(await company.journalLines(changed.data?.journalId as string)).toEqual(
    [
      [company.account("cost-of-service"), 70],
      [company.account("warranty"), -70]
    ]
  );
  const header = await db
    .selectFrom("serviceJob")
    .select(["coverage"])
    .where("id", "=", job.id)
    .executeTakeFirstOrThrow();
  expect(header.coverage).toBe("Billable");

  // Billable to Contract posts to the same account: no journal.
  const same = await company.postServiceJob({
    action: "set-coverage",
    serviceJobId: job.id,
    coverage: "Contract"
  });
  expect(same.error).toBeNull();
  expect(same.data?.journalId).toBeNull();
});

test("a coverage change moves the posted time to the new coverage account", async ({
  db
}) => {
  const company = await createServiceCompany(db);
  const { locationId } = await company.addStockedItem("unit", {
    quantity: 1,
    unitCost: 10
  });
  const job = await company.addJob({ locationId, coverage: "Billable" });
  await company.addTime(job.id, { hours: 1.5 });
  const posted = await company.postServiceJob({
    action: "post-time",
    serviceJobId: job.id
  });
  expect(posted.error).toBeNull();

  const changed = await company.postServiceJob({
    action: "set-coverage",
    serviceJobId: job.id,
    coverage: "Warranty"
  });
  expect(changed.error).toBeNull();
  expect(await company.journalLines(changed.data?.journalId as string)).toEqual(
    [
      [company.account("warranty"), 60],
      [company.account("cost-of-service"), -60]
    ]
  );
});

test("completion refuses a running clock", async ({ db }) => {
  const company = await createServiceCompany(db);
  const { locationId } = await company.addStockedItem("unit", {
    quantity: 1,
    unitCost: 10
  });
  const job = await company.addJob({ locationId });
  await company.addTime(job.id, { hours: 0, running: true });

  const running = await company.postServiceJob({
    action: "complete",
    serviceJobId: job.id
  });
  expect(running.error?.message).toBe("Stop the running clock first.");
});

test("completing a job from an RMA line moves the RMA on once the unit is back", async ({
  db
}) => {
  const company = await createServiceCompany(db);
  const { itemId, locationId } = await company.addStockedItem("unit", {
    quantity: 1,
    unitCost: 10
  });
  const rmaStatus = async (salesReturnOrderId: string) =>
    (
      await db
        .selectFrom("salesReturnOrder")
        .select(["status"])
        .where("id", "=", salesReturnOrderId)
        .executeTakeFirstOrThrow()
    ).status;

  // Not shipped back yet: the RMA stays In Progress.
  const held = await company.addReturnLine({ itemId });
  const heldJob = await company.addJob({
    locationId,
    salesReturnOrderLineId: held.lineId,
    estimateStatus: "Accepted"
  });
  const first = await company.postServiceJob({
    action: "complete",
    serviceJobId: heldJob.id
  });
  expect(first.error).toBeNull();
  expect(await rmaStatus(held.salesReturnOrderId)).toBe("In Progress");

  // Shipped back: completing the job completes the RMA, and reopening
  // the job moves it back.
  const shipped = await company.addReturnLine({ itemId, quantityShipped: 1 });
  const shippedJob = await company.addJob({
    locationId,
    salesReturnOrderLineId: shipped.lineId,
    estimateStatus: "Accepted"
  });
  const second = await company.postServiceJob({
    action: "complete",
    serviceJobId: shippedJob.id
  });
  expect(second.error).toBeNull();
  expect(await rmaStatus(shipped.salesReturnOrderId)).toBe("Completed");

  // The unit went back to the customer: the job cannot reopen.
  const refused = await company.postServiceJob({
    action: "reopen",
    serviceJobId: shippedJob.id
  });
  expect(refused.error?.message).toBe(SERVICE_JOB_UNIT_LEFT_ERROR);
  expect(await rmaStatus(shipped.salesReturnOrderId)).toBe("Completed");

  // Still at the depot: reopening works and keeps the RMA In Progress.
  const reopened = await company.postServiceJob({
    action: "reopen",
    serviceJobId: heldJob.id
  });
  expect(reopened.error).toBeNull();
  expect(reopened.data?.journalId).toBeNull();
  expect(await rmaStatus(held.salesReturnOrderId)).toBe("In Progress");
});

test("a job whose RMA unit was scrapped or replaced cannot reopen", async ({
  db
}) => {
  const company = await createServiceCompany(db);
  const { itemId, locationId } = await company.addStockedItem("unit", {
    quantity: 1,
    unitCost: 10
  });

  const scrapped = await company.addReturnLine({ itemId });
  await db
    .updateTable("salesReturnOrderLine")
    .set({ disposition: "Scrap" })
    .where("id", "=", scrapped.lineId)
    .execute();
  const scrappedJob = await company.addJob({
    locationId,
    status: "Completed",
    salesReturnOrderLineId: scrapped.lineId
  });
  const scrappedReopen = await company.postServiceJob({
    action: "reopen",
    serviceJobId: scrappedJob.id
  });
  expect(scrappedReopen.error?.message).toBe(SERVICE_JOB_UNIT_LEFT_ERROR);

  const replaced = await company.addReturnLine({ itemId });
  const salesOrderId = `${company.prefix}-replacement`;
  await seedBatch({ db }, async (trx) => {
    await trx
      .insertInto("salesOrder")
      .values({
        id: salesOrderId,
        salesOrderId,
        customerId: company.customerId,
        currencyCode: "USD",
        companyId: company.companyId,
        createdBy: PROJECT_TEST_USER
      })
      .execute();
    await trx
      .insertInto("salesOrderLine")
      .values({
        salesOrderId,
        salesOrderLineType: "Part",
        itemId,
        saleQuantity: 1,
        salesReturnOrderLineId: replaced.lineId,
        companyId: company.companyId,
        createdBy: PROJECT_TEST_USER
      })
      .execute();
  });
  const replacedJob = await company.addJob({
    locationId,
    status: "Completed",
    salesReturnOrderLineId: replaced.lineId
  });
  const replacedReopen = await company.postServiceJob({
    action: "reopen",
    serviceJobId: replacedJob.id
  });
  expect(replacedReopen.error?.message).toBe(SERVICE_JOB_UNIT_LEFT_ERROR);
});

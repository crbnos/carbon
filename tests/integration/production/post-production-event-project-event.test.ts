// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { callersOf } from "@tests/helpers/callers";
import { unwrap } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import {
  createProjectCompany,
  type ProjectCompany,
  PROJECT_TEST_USER
} from "@tests/helpers/project";
import { expect, test } from "@tests/helpers/test";
import {
  getProductionReport,
  getProductionReportExceptions
} from "~/modules/accounting/accounting.server";
import { postProductionEvent as postProductionEventBody } from "~/modules/production/production.service";
import { invokePosting } from "~/modules/shared/shared.service";

type Ctx = Parameters<typeof handlesOf>[0];

const postProductionEvent = (
  ctx: Ctx,
  input: Parameters<typeof postProductionEventBody>[1]
) =>
  invokePosting(
    handlesOf(ctx),
    "post-production-event",
    input,
    postProductionEventBody
  );

test("labor on a consume-to-project job posts to the project, and a repost reverses the prior ledger row", async ({
  db
}) => {
  const f = await createProjectCompany(db, { costTreatment: "Expense" });
  const { itemId, locationId } = await f.addStockedItem("bolt", {
    quantity: 10,
    unitCost: 10
  });
  const job = await f.addConsumeToProjectJob("a", {
    locationId,
    materialItemId: itemId,
    quantityPerParent: 1,
    jobQuantity: 1
  });
  const event = await f.db
    .insertInto("productionEvent")
    .values({
      jobOperationId: job.operationId,
      type: "Labor",
      startTime: "2026-10-05T08:00:00Z",
      endTime: "2026-10-05T10:00:00Z",
      employeeId: "system",
      workCenterId: job.workCenterId,
      companyId: f.companyId,
      createdBy: "system"
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  const first = await postProductionEvent(f.ctx, {
    productionEventId: event.id
  });
  expect(first.data?.success).toBe(true);

  const projectLines = () =>
    f.db
      .selectFrom("journalLine")
      .select(["id", "accountId", "amount"])
      .where("companyId", "=", f.companyId)
      .where("documentType", "=", "Production Event")
      .where("accountId", "=", f.account("project-expense"))
      .execute();
  const afterFirst = await projectLines();
  expect(afterFirst.map((line) => Number(line.amount))).toEqual([100]);
  const wipLines = await f.db
    .selectFrom("journalLine")
    .select("id")
    .where("companyId", "=", f.companyId)
    .where("accountId", "=", f.account("wip"))
    .execute();
  expect(wipLines).toEqual([]);
  const tags = await f.db
    .selectFrom("journalLineDimension")
    .select("valueId")
    .where("journalLineId", "=", afterFirst[0]!.id)
    .where("companyId", "=", f.companyId)
    .execute();
  expect(tags.map((tag) => tag.valueId)).toEqual(
    expect.arrayContaining([f.projectId, f.elementId])
  );

  await f.db
    .updateTable("productionEvent")
    .set({ endTime: "2026-10-05T11:00:00Z" })
    .where("id", "=", event.id)
    .where("companyId", "=", f.companyId)
    .execute();
  const second = await postProductionEvent(f.ctx, {
    productionEventId: event.id
  });
  expect(second.data?.success).toBe(true);

  const ledger = await f.db
    .selectFrom("projectLedger")
    .select([
      "id",
      "costType",
      "documentType",
      "documentId",
      "quantity",
      "amount",
      "reversalOfId",
      "journalLineId"
    ])
    .where("companyId", "=", f.companyId)
    .orderBy("createdAt")
    .orderBy("amount", "desc")
    .execute();
  expect(
    ledger.map((row) => [
      row.costType,
      row.documentType,
      row.documentId,
      Number(row.quantity),
      Number(row.amount)
    ])
  ).toEqual([
    ["Labor", "Production Event", event.id, 2, 100],
    ["Labor", "Production Event", event.id, 3, 150],
    ["Labor", "Production Event", event.id, -2, -100]
  ]);
  expect(ledger[0]!.journalLineId).toEqual(afterFirst[0]!.id);
  expect(ledger[2]!.reversalOfId).toEqual(ledger[0]!.id);
  // The reversal row names the repost's reversal line on the project
  // account (−100), so the revenue run can relieve it.
  const reversalLine = (await projectLines()).find(
    (line) => line.id === ledger[2]!.journalLineId
  );
  expect(Number(reversalLine?.amount)).toEqual(-100);

  const netProject = (await projectLines()).reduce(
    (sum, line) => sum + Number(line.amount),
    0
  );
  expect(netProject).toEqual(150);

  // Reversing the event (before a delete) nets the project to zero.
  const reversed = await postProductionEvent(f.ctx, {
    productionEventId: event.id,
    reverse: true
  });
  expect(reversed.data?.success).toBe(true);
  const total = await f.db
    .selectFrom("projectLedger")
    .select((eb) => eb.fn.sum<number>("amount").as("amount"))
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  expect(Number(total.amount)).toEqual(0);
});

/** One hour of Labor by `system` on a consume-to-project job, with the
 *  employee's job at the job's location in `laborCategoryId`. */
async function shopHour(
  f: ProjectCompany,
  options: { laborCategoryId: string | null; consumeToProject?: boolean }
) {
  const { itemId, locationId } = await f.addStockedItem("bolt", {
    quantity: 10,
    unitCost: 10
  });
  const job = await f.addConsumeToProjectJob("a", {
    locationId,
    materialItemId: itemId,
    quantityPerParent: 1,
    jobQuantity: 1,
    consumeToProject: options.consumeToProject
  });
  await f.db
    .insertInto("employeeJob")
    .values({
      id: PROJECT_TEST_USER,
      companyId: f.companyId,
      locationId,
      laborCategoryId: options.laborCategoryId
    })
    .execute();
  const event = await f.db
    .insertInto("productionEvent")
    .values({
      jobOperationId: job.operationId,
      type: "Labor",
      // 23:30 to 00:30 UTC: the work began on 2026-10-05 in New York.
      startTime: "2026-10-05T23:30:00Z",
      endTime: "2026-10-06T00:30:00Z",
      employeeId: PROJECT_TEST_USER,
      workCenterId: job.workCenterId,
      companyId: f.companyId,
      createdBy: PROJECT_TEST_USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return { itemId, locationId, job, eventId: event.id };
}

test("shop labor carries the employee's labor category on its Labor ledger row", async ({
  db
}) => {
  const f = await createProjectCompany(db, { costTreatment: "Expense" });
  const { eventId } = await shopHour(f, {
    laborCategoryId: f.laborCategoryId
  });
  const result = await postProductionEvent(f.ctx, {
    productionEventId: eventId
  });
  expect(result.data?.success).toBe(true);

  const ledger = await f.db
    .selectFrom("projectLedger")
    .select(["costType", "laborCategoryId", "quantity", "amount"])
    .where("companyId", "=", f.companyId)
    .execute();
  expect(
    ledger.map((row) => [
      row.costType,
      row.laborCategoryId,
      Number(row.quantity),
      Number(row.amount)
    ])
  ).toEqual([["Labor", f.laborCategoryId, 1, 50]]);
  // Standard timekeeping writes no timesheet entry.
  const entries = await f.db
    .selectFrom("timesheetEntry")
    .select("id")
    .where("companyId", "=", f.companyId)
    .execute();
  expect(entries).toEqual([]);
});

/** The absorption accounts in the Production report's tie-out, for all time. */
async function absorption(
  f: ProjectCompany,
  client: Parameters<typeof callersOf>[1]
) {
  const { tieOut } = unwrap(
    await getProductionReport(callersOf(f, client).system(), {
      startDate: "2000-01-01",
      endDate: "2099-12-31"
    })
  );
  if (!tieOut || tieOut === "unavailable") throw new Error(String(tieOut));
  return tieOut.absorption;
}

test("time moved from WIP to a project by an edit ties out, with the project's part listed apart", async ({
  db,
  client
}) => {
  const f = await createProjectCompany(db, { costTreatment: "Expense" });
  const { job, eventId } = await shopHour(f, {
    laborCategoryId: f.laborCategoryId,
    consumeToProject: false
  });
  const post = () => postProductionEvent(f.ctx, { productionEventId: eventId });
  expect((await post()).data?.success).toBe(true);
  await f.db
    .updateTable("job")
    .set({
      projectId: f.projectId,
      projectElementId: f.elementId,
      consumeToProject: true
    })
    .where("id", "=", job.jobId)
    .where("companyId", "=", f.companyId)
    .execute();

  // One journal takes the hour out of WIP and charges two to the project.
  await setEventEnd(f, eventId, "2026-10-06T01:30:00Z");
  expect((await post()).data?.success).toBe(true);
  const labor = (await absorption(f, client)).find(
    (account) => account.accountId === f.account("labor-absorption")
  );
  expect(labor).toMatchObject({
    report: 0,
    other: [{ sourceType: "Project Time", amount: 100 }],
    trialBalance: 100,
    difference: 0
  });
});

test("project labor and overhead on the account job WIP uses tie out in the Production report", async ({
  db,
  client
}) => {
  const f = await createProjectCompany(db, { costTreatment: "Contract" });
  // As a new company's defaults are: one account for both.
  await f.db
    .updateTable("accountDefault")
    .set({ projectWorkInProgressAccount: f.account("wip") })
    .where("companyId", "=", f.companyId)
    .execute();
  const { job, eventId } = await shopHour(f, {
    laborCategoryId: f.laborCategoryId
  });
  await f.db
    .updateTable("workCenter")
    .set({ overheadRate: 10 })
    .where("id", "=", job.workCenterId)
    .where("companyId", "=", f.companyId)
    .execute();
  const absorbed = async () =>
    (await absorption(f, client)).map((account) => [
      account.accountId,
      account.report,
      account.difference
    ]);

  const post = () => postProductionEvent(f.ctx, { productionEventId: eventId });
  expect((await post()).data?.success).toBe(true);
  expect(await absorbed()).toEqual(
    expect.arrayContaining([
      [f.account("labor-absorption"), 50, 0],
      [f.account("overhead-absorption"), 10, 0]
    ])
  );

  // Two hours instead of one: one line takes both amounts back.
  await setEventEnd(f, eventId, "2026-10-06T01:30:00Z");
  expect((await post()).data?.success).toBe(true);
  expect(await absorbed()).toEqual(
    expect.arrayContaining([
      [f.account("labor-absorption"), 100, 0],
      [f.account("overhead-absorption"), 20, 0]
    ])
  );
});

test("shop labor under a Time & Materials line bills at the labor category's bill rate", async ({
  db
}) => {
  const f = await createProjectCompany(db, { costTreatment: "Contract" });
  const { itemId, eventId } = await shopHour(f, {
    laborCategoryId: f.laborCategoryId
  });
  const customerId = `${f.prefix}-customer`;
  const contractId = `${f.prefix}-contract`;
  await f.db
    .updateTable("laborCategoryRate")
    .set({ billRate: 150 })
    .where("laborCategoryId", "=", f.laborCategoryId)
    .where("companyId", "=", f.companyId)
    .execute();
  await f.db
    .insertInto("customer")
    .values({ id: customerId, name: f.prefix, companyId: f.companyId })
    .execute();
  await f.db
    .insertInto("customerContract")
    .values({
      id: contractId,
      customerContractId: "CON-TM",
      name: "T&M",
      customerId,
      status: "Active",
      closeDate: "2026-01-01",
      startDate: "2026-01-01",
      currencyCode: "USD",
      companyId: f.companyId,
      createdBy: PROJECT_TEST_USER
    })
    .execute();
  await f.db
    .insertInto("customerContractLine")
    .values({
      id: `${contractId}-line`,
      customerContractId: contractId,
      revenueType: "One-time",
      itemId,
      description: "Engineering T&M",
      quantity: 1,
      rate: 0,
      startDate: "2026-01-01",
      billingMethod: "Time & Materials",
      revenueMethod: "Right to Invoice",
      projectId: f.projectId,
      projectElementId: f.elementId,
      companyId: f.companyId,
      createdBy: PROJECT_TEST_USER
    })
    .execute();

  const result = await postProductionEvent(f.ctx, {
    productionEventId: eventId
  });
  expect(result.data?.success).toBe(true);

  const items = await f.db
    .selectFrom("projectBillableItem")
    .select(["quantity", "unitPrice", "amount", "status", "statusReason"])
    .where("projectId", "=", f.projectId)
    .where("companyId", "=", f.companyId)
    .execute();
  expect(
    items.map((item) => [
      Number(item.quantity),
      Number(item.unitPrice),
      Number(item.amount),
      item.status,
      item.statusReason
    ])
  ).toEqual([[1, 150, 150, "Unbilled", null]]);
});

test("DCAA: shop labor writes a Draft timesheet entry with the job, and its overhead posts as before", async ({
  db
}) => {
  const f = await createProjectCompany(db, { costTreatment: "Expense" });
  await f.db
    .updateTable("companySettings")
    .set({ timekeepingControls: "DCAA" })
    .where("id", "=", f.companyId)
    .execute();
  const { job, eventId } = await shopHour(f, {
    laborCategoryId: f.laborCategoryId
  });
  await f.db
    .updateTable("workCenter")
    .set({ overheadRate: 10 })
    .where("id", "=", job.workCenterId)
    .where("companyId", "=", f.companyId)
    .execute();

  const result = await postProductionEvent(f.ctx, {
    productionEventId: eventId
  });
  expect(result.error).toBeNull();
  expect(result.data?.success).toBe(true);

  // No Labor ledger row and no labor journal pair: only the overhead.
  const ledger = await f.db
    .selectFrom("projectLedger")
    .select(["costType", "quantity", "amount"])
    .where("companyId", "=", f.companyId)
    .execute();
  expect(
    ledger.map((row) => [
      row.costType,
      Number(row.quantity),
      Number(row.amount)
    ])
  ).toEqual([["Overhead", 1, 10]]);
  const lines = await f.db
    .selectFrom("journalLine")
    .select(["accountId", "amount"])
    .where("companyId", "=", f.companyId)
    .orderBy("amount", "desc")
    .execute();
  expect(lines.map((line) => [line.accountId, Number(line.amount)])).toEqual([
    [f.account("project-expense"), 10],
    [f.account("overhead-absorption"), -10]
  ]);

  // One Draft entry on the event's day in New York, for the employee to
  // certify with the week.
  const entries = await f.db
    .selectFrom("timesheetEntry")
    .select([
      "employeeId",
      "entryDate",
      "projectId",
      "projectElementId",
      "laborCategoryId",
      "jobId",
      "jobOperationId",
      "productionEventId",
      "hours",
      "status"
    ])
    .where("companyId", "=", f.companyId)
    .execute();
  expect(
    entries.map((entry) => ({ ...entry, hours: Number(entry.hours) }))
  ).toEqual([
    {
      employeeId: PROJECT_TEST_USER,
      entryDate: "2026-10-05",
      projectId: f.projectId,
      projectElementId: f.elementId,
      laborCategoryId: f.laborCategoryId,
      jobId: job.jobId,
      jobOperationId: job.operationId,
      productionEventId: eventId,
      hours: 1,
      status: "Draft"
    }
  ]);
  const event = await f.db
    .selectFrom("productionEvent")
    .select("postedToGL")
    .where("id", "=", eventId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  expect(event.postedToGL).toBe(true);
});

test("DCAA: shop labor by a person with no labor category is refused", async ({
  db
}) => {
  const f = await createProjectCompany(db, { costTreatment: "Expense" });
  await f.db
    .updateTable("companySettings")
    .set({ timekeepingControls: "DCAA" })
    .where("id", "=", f.companyId)
    .execute();
  const { eventId } = await shopHour(f, { laborCategoryId: null });

  const result = await postProductionEvent(f.ctx, {
    productionEventId: eventId
  });
  expect(result.error?.message).toEqual(
    "Set a labor category on this person before they record project time"
  );
  const written = await f.db
    .selectFrom("timesheetEntry")
    .select("id")
    .where("companyId", "=", f.companyId)
    .execute();
  expect(written).toEqual([]);
});

/** The event's timesheet entries: [hours, status], oldest first. */
async function eventEntries(f: ProjectCompany, eventId: string) {
  const rows = await f.db
    .selectFrom("timesheetEntry")
    .select(["hours", "status"])
    .where("productionEventId", "=", eventId)
    .where("companyId", "=", f.companyId)
    .orderBy("createdAt")
    .orderBy("id")
    .execute();
  return rows.map((row) => [Number(row.hours), row.status]);
}

async function entryIds(f: ProjectCompany, eventId: string) {
  const rows = await f.db
    .selectFrom("timesheetEntry")
    .select("id")
    .where("productionEventId", "=", eventId)
    .where("companyId", "=", f.companyId)
    .orderBy("createdAt")
    .orderBy("id")
    .execute();
  return rows.map((row) => row.id);
}

async function setEventEnd(
  f: ProjectCompany,
  eventId: string,
  endTime: string
) {
  await f.db
    .updateTable("productionEvent")
    .set({ endTime })
    .where("id", "=", eventId)
    .where("companyId", "=", f.companyId)
    .execute();
}

test("DCAA: an edit of the event updates its Draft entry, and a reversal removes it", async ({
  db,
  client
}) => {
  const f = await createProjectCompany(db, { costTreatment: "Expense" });
  await f.db
    .updateTable("companySettings")
    .set({ timekeepingControls: "DCAA" })
    .where("id", "=", f.companyId)
    .execute();
  const { eventId } = await shopHour(f, {
    laborCategoryId: f.laborCategoryId
  });
  const post = (reverse?: boolean) =>
    postProductionEvent(f.ctx, { productionEventId: eventId, reverse });

  expect((await post()).data?.success).toBe(true);
  expect(await eventEntries(f, eventId)).toEqual([[1, "Draft"]]);
  const [first] = await entryIds(f, eventId);

  // Two hours instead of one: the same entry, re-posted.
  await setEventEnd(f, eventId, "2026-10-06T01:30:00Z");
  expect((await post()).data?.success).toBe(true);
  expect(await eventEntries(f, eventId)).toEqual([[2, "Draft"]]);
  expect(await entryIds(f, eventId)).toEqual([first]);
  // The timesheet posts the labor, so the hours are no exception.
  const { rows } = unwrap(
    await getProductionReportExceptions(callersOf(f, client).system(), {
      startDate: "2026-10-01",
      endDate: "2026-10-31"
    })
  );
  expect(rows).toEqual([]);

  // Deleting the event reverses it first: the entry goes.
  expect((await post(true)).data?.success).toBe(true);
  expect(await eventEntries(f, eventId)).toEqual([]);
});

test("DCAA: an edit of submitted hours is refused until the timesheet is corrected", async ({
  db
}) => {
  const f = await createProjectCompany(db, { costTreatment: "Expense" });
  await f.db
    .updateTable("companySettings")
    .set({ timekeepingControls: "DCAA" })
    .where("id", "=", f.companyId)
    .execute();
  const { eventId } = await shopHour(f, {
    laborCategoryId: f.laborCategoryId
  });
  expect(
    (await postProductionEvent(f.ctx, { productionEventId: eventId })).data
      ?.success
  ).toBe(true);
  const entry = await f.db
    .updateTable("timesheetEntry")
    .set({ status: "Posted" })
    .where("productionEventId", "=", eventId)
    .where("companyId", "=", f.companyId)
    .returningAll()
    .executeTakeFirstOrThrow();

  await setEventEnd(f, eventId, "2026-10-06T01:30:00Z");
  const refused = await postProductionEvent(f.ctx, {
    productionEventId: eventId
  });
  expect(refused.error?.message).toEqual(
    "These hours are posted. Correct the timesheet entry to 2 hours first."
  );
  expect(await eventEntries(f, eventId)).toEqual([[1, "Posted"]]);

  // The correction createTimesheetCorrection writes (a reversal and a
  // replacement, both carrying the link): the event then posts.
  const { id: _id, createdAt: _createdAt, ...copy } = entry;
  await f.db
    .insertInto("timesheetEntry")
    .values([
      {
        ...copy,
        hours: -1,
        status: "Submitted",
        reversalOfId: entry.id,
        correctionReason: "Two hours, not one"
      },
      {
        ...copy,
        hours: 2,
        status: "Submitted",
        correctionOfId: entry.id,
        correctionReason: "Two hours, not one"
      }
    ])
    .execute();
  const posted = await postProductionEvent(f.ctx, {
    productionEventId: eventId
  });
  expect(posted.error).toBeNull();
  expect(posted.data?.success).toBe(true);
  // The correction pair shares one createdAt: compare the hours sorted.
  expect(
    (await eventEntries(f, eventId))
      .map(([hours]) => Number(hours))
      .sort((a, b) => a - b)
  ).toEqual([-1, 1, 2]);
});

test("DCAA: an edit of submitted hours is refused until the entry is rejected, then reuses it", async ({
  db
}) => {
  const f = await createProjectCompany(db, { costTreatment: "Expense" });
  await f.db
    .updateTable("companySettings")
    .set({ timekeepingControls: "DCAA" })
    .where("id", "=", f.companyId)
    .execute();
  const { eventId } = await shopHour(f, {
    laborCategoryId: f.laborCategoryId
  });
  const post = () => postProductionEvent(f.ctx, { productionEventId: eventId });
  expect((await post()).data?.success).toBe(true);
  const [entryId] = await entryIds(f, eventId);
  const setStatus = (status: "Submitted" | "Rejected") =>
    f.db
      .updateTable("timesheetEntry")
      .set({ status, rejectionNote: status === "Rejected" ? "Recheck" : null })
      .where("id", "=", entryId!)
      .where("companyId", "=", f.companyId)
      .execute();

  await setStatus("Submitted");
  await setEventEnd(f, eventId, "2026-10-06T01:30:00Z");
  expect((await post()).error?.message).toEqual(
    "These hours are on a submitted timesheet. Reject the entry, then save the event again."
  );
  expect(await eventEntries(f, eventId)).toEqual([[1, "Submitted"]]);

  await setStatus("Rejected");
  expect((await post()).data?.success).toBe(true);
  expect(await eventEntries(f, eventId)).toEqual([[2, "Draft"]]);
  expect(await entryIds(f, eventId)).toEqual([entryId]);
});

test("DCAA: an event turned into machine time drops its labor entry; one with no person is refused", async ({
  db
}) => {
  const f = await createProjectCompany(db, { costTreatment: "Expense" });
  await f.db
    .updateTable("companySettings")
    .set({ timekeepingControls: "DCAA" })
    .where("id", "=", f.companyId)
    .execute();
  const { eventId } = await shopHour(f, {
    laborCategoryId: f.laborCategoryId
  });
  const post = () => postProductionEvent(f.ctx, { productionEventId: eventId });
  expect((await post()).data?.success).toBe(true);
  expect(await eventEntries(f, eventId)).toEqual([[1, "Draft"]]);

  const setEvent = (values: {
    type?: "Labor" | "Machine";
    employeeId?: string | null;
  }) =>
    f.db
      .updateTable("productionEvent")
      .set(values)
      .where("id", "=", eventId)
      .where("companyId", "=", f.companyId)
      .execute();

  await setEvent({ type: "Machine" });
  expect((await post()).data?.success).toBe(true);
  expect(await eventEntries(f, eventId)).toEqual([]);

  // Labor with no person: no timesheet to put it on, and its cost is
  // not posted either, so the event is refused.
  await setEvent({ type: "Labor", employeeId: null });
  expect((await post()).error?.message).toEqual(
    "Set the person on this event: project time under DCAA belongs to a person's timesheet"
  );
  expect(await eventEntries(f, eventId)).toEqual([]);
});

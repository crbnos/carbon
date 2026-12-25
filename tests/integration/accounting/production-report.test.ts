// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The Production report over jobs posted by the real postings. Each case ends
// with a zero difference against the Trial Balance.

import { saveOpeningTrialBalance } from "@carbon/database/accounting-cutover-reads";
import {
  createJob as createUnbookedJob,
  createUnbookedCompany,
  moveBeforeCutover,
  receiveFiveParts
} from "@tests/helpers/accounting-activation";
import { callersOf } from "@tests/helpers/callers";
import {
  type Company,
  createJob,
  createWorkCenter,
  seedBatch,
  unwrap,
  USER
} from "@tests/helpers/company";
import { stockPart } from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import {
  completeJob,
  outsideProcessingOrder,
  receive
} from "@tests/helpers/outside-processing";
import {
  monthsBefore,
  openLedger,
  postedOn
} from "@tests/helpers/posting-dates";
import { expect, test } from "@tests/helpers/test";
import type { claims } from "@tests/helpers/test-context";
import {
  getProductionReport,
  getProductionReportExceptions,
  getProductionReportItems,
  getProductionReportJobs,
  getProductionReportLines,
  getProductionReportTab
} from "~/modules/accounting/accounting.server";
import {
  activateAccounting,
  reverseJournalEntry
} from "~/modules/accounting/accounting.service";
import { productionTies } from "~/modules/accounting/accounting.utils";
import { issueMaterial } from "~/modules/inventory/inventory.service";
import { closeJob as closeJobOperation } from "~/modules/production/production.server";
import {
  closeJob,
  postProductionEvent
} from "~/modules/production/production.service";
import { invokePosting } from "~/modules/shared/shared.service";

const reporting = { "accounting.reporting": ["view"] } satisfies Parameters<
  typeof claims
>[0];
/** The Lines tab lists journal lines: it also needs Journal Entries. */
const reportingAndJournals = {
  ...reporting,
  "accounting.journalEntries": ["view"]
} satisfies Parameters<typeof claims>[0];
const reportingAndPeople = {
  ...reportingAndJournals,
  "people.employees": ["view"]
} satisfies Parameters<typeof claims>[0];

type Period = { startDate: string; endDate: string };
type Caller = ReturnType<ReturnType<typeof callersOf>["employee"]>;

/** The ledger, both absorption accounts, a bench at 60 of labor and 30 of
 *  overhead an hour, and 20 parts at 10 on the first day. */
async function openShop(company: Company) {
  const months = await openLedger(company);
  const overheadAccountId = `${company.prefix}-overhead-absorption`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("account")
      .values({
        id: overheadAccountId,
        name: "overhead-absorption",
        class: "Expense",
        incomeBalance: "Income Statement",
        companyGroupId: company.groupId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("accountDefault")
      .set({
        laborAbsorptionAccount: company.account("labor-absorption"),
        overheadAbsorptionAccount: overheadAccountId
      })
      .where("companyId", "=", company.companyId)
      .execute();
  });
  const workCenterId = await createWorkCenter(company);
  await company.db
    .updateTable("workCenter")
    .set({ overheadRate: 30 })
    .where("id", "=", workCenterId)
    .where("companyId", "=", company.companyId)
    .execute();
  await postedOn(company, months.first.day(1), () => stockPart(company, 20));
  return { ...months, workCenterId };
}

/** Issues `quantity` of the part to the job by hand. */
const issueParts = async (
  company: Pick<Company, "ctx" | "partId">,
  job: { operationId: string; materialId: string },
  quantity = 2
) =>
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "issue",
      {
        type: "partToOperation",
        id: job.operationId,
        itemId: company.partId,
        materialId: job.materialId,
        quantity,
        adjustmentType: "Negative Adjmt."
      },
      issueMaterial
    )
  );

/** A finished labor entry of `hours`, from noon on `date`. */
async function workOn(
  company: Company,
  operationId: string,
  workCenterId: string,
  date: string,
  hours = 1
) {
  const event = await company.db
    .insertInto("productionEvent")
    .values({
      jobOperationId: operationId,
      type: "Labor",
      startTime: `${date}T17:00:00Z`,
      endTime: `${date}T${17 + hours}:00:00Z`,
      workCenterId,
      employeeId: USER,
      companyId: company.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  return event.id;
}

const postTime = async (company: Company, productionEventId: string) =>
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-production-event",
      { productionEventId },
      postProductionEvent
    )
  );

/** The rows of every tab for a period, after checking that they agree with
 *  each other and with the Trial Balance. `wip` is opening WIP, the movements
 *  that are not zero, and closing WIP. */
async function readTied(caller: Caller, { startDate, endDate }: Period) {
  const period = { startDate, endDate };
  const summary = unwrap(await getProductionReport(caller, period));
  const jobs = unwrap(await getProductionReportJobs(caller, period)).rows;
  const items = unwrap(await getProductionReportItems(caller, period)).rows;
  const lines = unwrap(await getProductionReportLines(caller, period)).rows;

  const { tieOut } = summary;
  expect(
    tieOut !== null && tieOut !== "unavailable" && productionTies(tieOut),
    JSON.stringify(tieOut, null, 1)
  ).toBe(true);
  const sum = (amounts: number[]) =>
    Math.round(amounts.reduce((total, amount) => total + amount, 0) * 1e5) /
    1e5;
  for (const [movement, amount] of Object.entries(summary.movements)) {
    expect(
      [
        movement,
        sum(
          lines
            .filter((line) => line.movement === movement)
            .map((line) => line.amount)
        )
      ],
      movement
    ).toEqual([movement, amount]);
  }
  expect(sum(jobs.map((job) => job.closingWip))).toBe(summary.closing);
  expect(sum(jobs.map((job) => job.openingWip))).toBe(summary.opening);
  const moved = Object.fromEntries(
    Object.entries(summary.movements).filter(([, amount]) => amount !== 0)
  );
  return {
    wip: [summary.opening, moved, summary.closing],
    cutoverDate: summary.cutoverDate,
    jobs,
    items,
    lines
  };
}

test("a job across two months moves in each what posted in it, an edited time entry included", async ({
  as,
  company
}) => {
  const { first, second, workCenterId } = await openShop(company);
  const job = await createJob(company, "1");
  const event = await postedOn(company, first.day(12), async () => {
    await issueParts(company, job);
    const id = await workOn(
      company,
      job.operationId,
      workCenterId,
      first.day(12)
    );
    await postTime(company, id);
    return id;
  });
  // The next month the hour becomes two, and the unit goes to stock.
  await postedOn(company, second.day(4), async () => {
    await company.db
      .updateTable("productionEvent")
      .set({ endTime: `${first.day(12)}T19:00:00Z` })
      .where("id", "=", event)
      .where("companyId", "=", company.companyId)
      .execute();
    await postTime(company, event);
    await completeJob(company, job.jobId, 1);
  });

  const caller = as.employee(reportingAndJournals);
  const opened = await readTied(caller, first);
  expect(opened.wip).toEqual([
    0,
    { "Materials Issued": 20, Labor: 60, Overhead: 30 },
    110
  ]);
  expect(opened.items).toMatchObject([
    { itemId: company.partId, quantityConsumed: 2, costConsumed: 20 }
  ]);

  const finished = await readTied(caller, second);
  expect(finished.wip).toEqual([
    110,
    { Labor: 60, Overhead: 30, "Received to Stock": -200 },
    0
  ]);
  expect(finished.jobs).toMatchObject([
    {
      id: job.jobId,
      jobNumber: "J-1",
      openingWip: 110,
      labor: 60,
      overhead: 30,
      receivedToStock: -200,
      closingWip: 0,
      quantityReceived: 1,
      lastActivityDate: second.day(4)
    }
  ]);
  expect(finished.items).toMatchObject([
    { itemId: company.assemblyId, quantityProduced: 1, costProduced: 200 }
  ]);
  // The edited hours were worked in the first month and posted in the second.
  expect(
    finished.lines
      .filter((line) => line.movement === "Labor")
      .map((line) => [line.workDate, line.postingDate, line.amount])
  ).toEqual(
    expect.arrayContaining([
      [first.day(12), second.day(4), -60],
      [first.day(12), second.day(4), 120]
    ])
  );
});

test("outside processing, scrap and a close with a balance each leave WIP as their own movement", async ({
  as,
  company
}) => {
  const { first, second } = await openShop(company);
  const outside = await postedOn(company, first.day(6), async () => {
    const order = await outsideProcessingOrder(company);
    // 4 of the 10 are back, at 5 each: the operation is still open.
    await receive(company, order.purchaseOrderId, 4);
    return order;
  });
  const scrapped = await createJob(company, "scrapped", 2);
  const reason = await company.db
    .insertInto("scrapReason")
    .values({
      name: `${company.prefix} dented`,
      companyId: company.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  // Scrapping one unit uses up its two parts and takes their cost out again.
  await postedOn(company, first.day(7), async () => {
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "issue",
        {
          type: "jobOperationScrap",
          jobOperationId: scrapped.operationId,
          quantity: 1,
          scrapReasonId: reason.id
        },
        issueMaterial
      )
    );
    await company.db
      .updateTable("productionQuantity")
      .set({ createdAt: `${first.day(7)}T17:00:00Z` })
      .where("jobOperationId", "=", scrapped.operationId)
      .where("companyId", "=", company.companyId)
      .execute();
  });

  const caller = as.employee(reportingAndJournals);
  const month = await readTied(caller, first);
  expect(month.wip).toEqual([
    0,
    { "Materials Issued": 20, "Outside Processing": 20, Scrapped: -20 },
    20
  ]);
  expect(
    month.jobs.map((row) => [
      row.jobNumber,
      row.quantityScrapped,
      row.closingWip
    ])
  ).toEqual([
    ["J-scrapped", 1, 0],
    ["J-outside", 0, 20]
  ]);
  const units = (lines: typeof month.lines) =>
    lines.map((line) => [line.movement, line.quantity]);
  expect(units(month.lines).toSorted()).toEqual([
    ["Materials Issued", 2],
    ["Outside Processing", 4],
    ["Scrapped", 1]
  ]);

  // Two more scrapped the same day with no posting: only those are left out.
  await company.db
    .insertInto("productionQuantity")
    .values({
      jobOperationId: scrapped.operationId,
      type: "Scrap",
      quantity: 2,
      scrapReasonId: reason.id,
      createdAt: `${first.day(7)}T19:00:00Z`,
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();
  const exceptions = unwrap(await getProductionReportExceptions(caller, first));
  expect(
    exceptions.rows.map(({ type, jobNumber, date, quantity }) => [
      type,
      jobNumber,
      date,
      quantity
    ])
  ).toEqual([["Scrap Not Posted", "J-scrapped", first.day(7), 2]]);

  await postedOn(company, second.day(2), async () => {
    await closeJob(company.service, { jobId: outside.jobId });
  });
  const closed = await readTied(caller, second);
  expect(closed.wip).toEqual([20, { "Variance at Close": -20 }, 0]);
  expect(units(closed.lines)).toEqual([["Variance at Close", null]]);
});

test("what production left out of the ledger is on the exceptions list", async ({
  as,
  company
}) => {
  const { first, workCenterId } = await openShop(company);
  // Stock with no cost: a second part, received and issued at zero.
  const freeId = `${company.prefix}-free`;
  await seedBatch(company, (trx) =>
    trx
      .insertInto("item")
      .values({
        id: freeId,
        readableId: `${company.prefix}-FREE`,
        name: "Sample washer",
        type: "Part",
        itemTrackingType: "Inventory",
        replenishmentSystem: "Buy",
        unitOfMeasureCode: "EA",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute()
  );
  const job = await createJob(company, "1");
  await company.db
    .updateTable("jobMaterial")
    .set({ itemId: freeId })
    .where("id", "=", job.materialId)
    .where("companyId", "=", company.companyId)
    .execute();
  const free = { ...company, partId: freeId };
  await postedOn(company, first.day(3), async () => {
    await stockPart(free, 5);
    await issueParts(free, job, 3);
  });
  // Two hours nobody posted, and one posted at a work center with no rates.
  await workOn(company, job.operationId, workCenterId, first.day(4), 2);
  const unrated = await company.db
    .insertInto("workCenter")
    .values({
      name: `${company.prefix} unrated`,
      locationId: company.locationId,
      companyId: company.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const event = await workOn(
    company,
    job.operationId,
    unrated.id,
    first.day(5)
  );
  await postedOn(company, first.day(5), () => postTime(company, event));
  // Scrap of a unit made only of the free part has no cost to post, whatever
  // an operation alongside it uses.
  const alongside = await company.db
    .insertInto("jobOperation")
    .columns([
      "jobId",
      "jobMakeMethodId",
      "processId",
      "description",
      "companyId",
      "createdBy"
    ])
    .expression((eb) =>
      eb
        .selectFrom("jobOperation")
        .select([
          "jobId",
          "jobMakeMethodId",
          "processId",
          "description",
          "companyId",
          "createdBy"
        ])
        .where("id", "=", job.operationId)
        .where("companyId", "=", company.companyId)
    )
    .returning(["id", "jobMakeMethodId"])
    .executeTakeFirstOrThrow();
  await company.db
    .insertInto("jobMaterial")
    .values({
      jobId: job.jobId,
      jobMakeMethodId: alongside.jobMakeMethodId!,
      jobOperationId: alongside.id,
      itemId: company.partId,
      itemType: "Part",
      methodType: "Pull from Inventory",
      description: "Bracket",
      quantity: 1,
      unitOfMeasureCode: "EA",
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();
  await company.db
    .insertInto("productionQuantity")
    .values({
      jobOperationId: job.operationId,
      type: "Scrap",
      quantity: 1,
      createdAt: `${first.day(6)}T17:00:00Z`,
      companyId: company.companyId,
      createdBy: USER
    })
    .execute();

  const { rows } = unwrap(
    await getProductionReportExceptions(as.employee(reporting), first)
  );
  expect(
    rows.map(({ type, date, quantity, unitOfMeasureCode }) => [
      type,
      date,
      quantity,
      unitOfMeasureCode
    ])
  ).toEqual([
    ["Time Without Cost", first.day(5), 1, "HUR"],
    ["Time Not Posted", first.day(4), 2, "HUR"],
    ["Material Without Cost", first.day(3), 3, "EA"]
  ]);
  const month = await readTied(as.employee(reportingAndJournals), first);
  expect(month.wip).toEqual([0, {}, 0]);
  expect(month.items).toMatchObject([
    { itemId: freeId, quantityConsumed: 3, costConsumed: 0 }
  ]);
});

test("the units issued with no cost are listed when others of the part had one that day", async ({
  as,
  company
}) => {
  const { first } = await openShop(company);
  const job = await createJob(company, "1");
  const setUnitCost = (unitCost: number) =>
    company.db
      .updateTable("itemCost")
      .set({ unitCost })
      .where("itemId", "=", company.partId)
      .where("companyId", "=", company.companyId)
      .execute();
  await postedOn(company, first.day(3), async () => {
    await issueParts(company, job, 2);
    await company.db
      .updateTable("costLedger")
      .set({ remainingQuantity: 0 })
      .where("itemId", "=", company.partId)
      .where("companyId", "=", company.companyId)
      .execute();
    await setUnitCost(0);
    await issueParts(company, job, 3);
  });

  const { rows } = unwrap(
    await getProductionReportExceptions(as.employee(reporting), first)
  );
  expect(
    rows.map(({ type, date, quantity }) => [type, date, quantity])
  ).toEqual([["Material Without Cost", first.day(3), 3]]);
});

test("a closed job is listed while it holds WIP, from the first period that ends with it", async ({
  as,
  client,
  company
}) => {
  const { first, second } = await openShop(company);
  const issued = async (key: string) => {
    const job = await createJob(company, key);
    await postedOn(company, first.day(3), () => issueParts(company, job));
    return job.jobId;
  };
  const setStatus = (jobId: string, status: "Completed" | "Closed") =>
    company.db
      .updateTable("job")
      .set({ status })
      .where("id", "=", jobId)
      .where("companyId", "=", company.companyId)
      .execute();
  const close = async (jobId: string, date: string) => {
    await setStatus(jobId, "Completed");
    const closed = await postedOn(company, date, () =>
      closeJobOperation(
        as.employee({ "production.jobs": ["view", "update"] }),
        { jobId }
      )
    );
    expect(unwrap(closed).warning).toBeNull();
  };

  await close(await issued("closed"), first.day(5));
  // Open at the end of the first month, so its WIP there is right.
  await close(await issued("closed-later"), second.day(2));
  // A close whose write-off failed leaves the status and the cost.
  await setStatus(await issued("not-written-off"), "Closed");
  const reversedJobId = await issued("reversed");
  await close(reversedJobId, first.day(5));
  const issue = await company.db
    .selectFrom("journal")
    .innerJoin("journalLine", "journalLine.journalId", "journal.id")
    .select("journal.id")
    .where("journal.companyId", "=", company.companyId)
    .where("journal.sourceType", "=", "Job Consumption")
    .where("journalLine.documentId", "=", reversedJobId)
    .executeTakeFirstOrThrow();
  const reversal = await reverseJournalEntry(client, company.db, issue.id, {
    postingDate: second.day(4),
    companyId: company.companyId,
    userId: USER
  });
  expect(reversal.error).toBeNull();

  const listed = async (period: Period) =>
    unwrap(
      await getProductionReportExceptions(as.employee(reporting), {
        startDate: period.startDate,
        endDate: period.endDate
      })
    ).rows.map(({ type, jobNumber, date, quantity, amount }) => [
      type,
      jobNumber,
      date,
      quantity,
      amount
    ]);
  const notWrittenOff = [
    "Closed Job With WIP",
    "J-not-written-off",
    first.day(3),
    null,
    20
  ];
  expect(await listed(first)).toEqual([notWrittenOff]);
  expect(await listed(second)).toEqual([
    ["Closed Job With WIP", "J-reversed", second.day(4), null, -20],
    notWrittenOff
  ]);
});

test("a journal reversed by hand takes the cost out of WIP, counts no units and leaves a stock difference", async ({
  as,
  client,
  company
}) => {
  const { first } = await openShop(company);
  const job = await createJob(company, "1");
  await postedOn(company, first.day(3), () => issueParts(company, job));
  const issue = await company.db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("sourceType", "=", "Job Consumption")
    .executeTakeFirstOrThrow();
  const reversed = await reverseJournalEntry(client, company.db, issue.id, {
    postingDate: first.day(4),
    companyId: company.companyId,
    userId: USER
  });
  expect(reversed.error).toBeNull();

  const caller = as.employee(reportingAndJournals);
  const { rows } = unwrap(await getProductionReportLines(caller, first));
  expect(
    rows
      .map((line) => [line.postingDate, line.amount, line.quantity])
      .toSorted()
  ).toEqual([
    [first.day(3), 20, 2],
    [first.day(4), -20, null]
  ]);
  // The parts are still issued in the stock ledgers.
  const { tieOut } = unwrap(await getProductionReport(caller, first));
  expect(tieOut).toMatchObject({ closingWip: { report: 0, difference: 0 } });
  expect(
    tieOut && tieOut !== "unavailable"
      ? tieOut.stock.map((line) => [line.direction, line.difference])
      : tieOut
  ).toEqual([["Consumed", 20]]);
});

test("the person is named only to a caller who can view employees", async ({
  as,
  company
}) => {
  const { first, workCenterId } = await openShop(company);
  const job = await createJob(company, "1");
  const event = await workOn(
    company,
    job.operationId,
    workCenterId,
    first.day(2)
  );
  await postedOn(company, first.day(2), () => postTime(company, event));

  const people = async (caller: Caller) =>
    new Set(
      unwrap(await getProductionReportLines(caller, first)).rows.map(
        (line) => line.employeeId
      )
    );
  expect(await people(as.employee(reportingAndJournals))).toEqual(
    new Set([null])
  );
  expect(await people(as.employee(reportingAndPeople))).toEqual(
    new Set([USER])
  );
  // A filter by person would tell what the rows do not.
  const byPerson = {
    ...first,
    filters: [{ column: "employeeId", operator: "eq", value: USER }]
  };
  const refused = await getProductionReportLines(
    as.employee(reportingAndJournals),
    byPerson
  );
  expect(refused.isErr() && refused.error.message).toBe(
    "Filtering or sorting by employee needs View on Employees"
  );
  const denied = await getProductionReport(
    as.employee({ "production.jobs": "all" }),
    first
  );
  expect(denied.isErr() && denied.error.category).toBe("forbidden");
});

for (const page of ["accounting.paymentTerms", "parts.parts"] as const) {
  test(`the report is refused to a caller who holds ${page} and not Reporting`, async ({
    as,
    company
  }) => {
    const { first } = monthsBefore(company);
    const period = { startDate: first.startDate, endDate: first.endDate };
    for (const caller of [
      as.employee({ [page]: ["view"] }),
      as.apiKey({ [page]: ["view"] })
    ]) {
      for (const denied of [
        await getProductionReport(caller, period),
        await getProductionReportJobs(caller, period),
        await getProductionReportItems(caller, period),
        await getProductionReportLines(caller, period),
        await getProductionReportExceptions(caller, period),
        await getProductionReportTab(caller, { ...period, tab: "jobs" })
      ]) {
        expect(denied.isErr() && denied.error.category).toBe("forbidden");
      }
    }
  });
}

test("the Lines tab and its rows are refused to a caller with Reporting and not Journal Entries", async ({
  as,
  company
}) => {
  const { first } = monthsBefore(company);
  const period = { startDate: first.startDate, endDate: first.endDate };
  for (const caller of [as.employee(reporting), as.apiKey(reporting)]) {
    for (const denied of [
      await getProductionReportLines(caller, period),
      await getProductionReportTab(caller, { ...period, tab: "lines" })
    ]) {
      expect(denied).toBeRefused({ category: "forbidden" });
    }
    // The other tabs still open.
    expect(
      await getProductionReportTab(caller, { ...period, tab: "jobs" })
    ).toBeOk(expect.objectContaining({ tab: "jobs" }));
  }
});

test("each tab reads one company's jobs", async ({
  as,
  company,
  otherCompany
}) => {
  const { first } = await openShop(company);
  await openShop(otherCompany);
  const foreign = await createJob(otherCompany, "9");
  await postedOn(otherCompany, first.day(3), () =>
    issueParts(otherCompany, foreign)
  );
  for (const key of ["1", "2", "3"]) {
    const job = await createJob(company, key);
    await postedOn(company, first.day(3), () => issueParts(company, job));
  }

  const caller = as.employee(reportingAndJournals);
  const month = await readTied(caller, first);
  expect(month.jobs.map((job) => job.jobNumber)).toEqual(["J-3", "J-2", "J-1"]);
  const page = unwrap(
    await getProductionReportJobs(caller, { ...first, limit: 1, offset: 2 })
  );
  expect([page.count, page.rows.map((job) => job.jobNumber)]).toEqual([
    3,
    ["J-1"]
  ]);
});

test("a job open when accounting was set up starts from the cutover's item for it", async ({
  client,
  db
}) => {
  const company = await createUnbookedCompany(db);
  await receiveFiveParts(company, { id: "po-1", unitPrice: 10 });
  const job = await createUnbookedJob(company);
  await issueParts(company, job);
  await moveBeforeCutover(company);

  // 30 of stock and the job's 20, against what was received.
  await db
    .updateTable("accountDefault")
    .set({ scrapAccount: company.account("scrap") })
    .where("companyId", "=", company.companyId)
    .execute();
  const args = {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  };
  await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: company.account("inventory"), debit: 30, credit: 0 },
      { accountId: company.account("wip"), debit: 20, credit: 0 },
      { accountId: company.account("grni"), debit: 0, credit: 50 }
    ]
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "activate-accounting",
      { ...args, confirmation: company.companyName },
      activateAccounting
    )
  );
  await completeJob({ ...company, db } as unknown as Company, job.jobId, 1);

  const caller = callersOf(company, client).employee(reportingAndJournals);
  const month = await readTied(caller, {
    startDate: company.cutoverDate,
    endDate: company.today
  });
  expect(month.cutoverDate).toBe(company.cutoverDate);
  expect(month.wip).toEqual([20, { "Received to Stock": -20 }, 0]);
  const across = await readTied(caller, {
    startDate: company.beforeCutover,
    endDate: company.today
  });
  expect(across.wip).toEqual([
    0,
    { "Opening at Cutover": 20, "Received to Stock": -20 },
    0
  ]);
});

test("before accounting is set up the report has no cost and says so", async ({
  as,
  company
}) => {
  await stockPart(company, 10);
  const job = await createJob(company, "1");
  await issueParts(company, job);
  const report = unwrap(
    await getProductionReport(as.employee(reporting), {
      startDate: company.cutoverDate,
      endDate: company.today
    })
  );
  expect(report).toMatchObject({
    cutoverDate: null,
    opening: 0,
    closing: 0,
    tieOut: null
  });
});

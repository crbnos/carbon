// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

// The commercial Percent Complete synthesizer through the real revenue
// recognition proposal: the spec's Phase 4b cases (Percent Complete, the next
// month's catch-up, the ceiling, the loss provision), a rebuilt month that
// relieves each ledger row once.

import { generateCostPlusItems } from "@carbon/ee/project-revenue.server";
import { datetime } from "@carbon/utils/datetime";
import { endOfMonth } from "@internationalized/date";
import { type Db } from "@tests/helpers/database";
import { handlesOf } from "@tests/helpers/handles";
import {
  type BillingCompany,
  createBillingCompany
} from "@tests/helpers/project-billing";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  postRevenueRecognitionRun,
  proposeRevenueRecognitionRun
} from "~/modules/accounting/accounting.service";
import { postProjectIssue } from "~/modules/projects/projects.service";
import { invokePosting } from "~/modules/shared/shared.service";

async function createCompany(db: Db) {
  const f = await createBillingCompany(db);
  await f.addAccounting();
  return f;
}

/** The proposal on the system's service context, so a failure surfaces
 *  with its own message. */
async function propose(f: BillingCompany, periodEnd: string) {
  const proposal = await proposeRevenueRecognitionRun(f.service, {
    periodEnd
  });
  return proposal?.id ?? null;
}

/** A proposal's run: a Draft for its month end. */
async function runOf(f: BillingCompany, runId: string | null) {
  return f.db
    .selectFrom("revenueRecognitionRun")
    .select(["status", sql<string>`"periodEnd"::text`.as("periodEnd")])
    .where("id", "=", runId ?? "")
    .where("companyId", "=", f.companyId)
    .executeTakeFirst();
}

/** A project with a billing element and a Percent Complete line on it. The
 *  billing element's estimate at completion is the EAC. */
async function percentCompleteLine(
  f: BillingCompany,
  input: {
    key: string;
    billingMethod: "Fixed" | "Cost Plus";
    estimateAtCompletion: number;
    ceilingAmount?: number;
    scheduledTotal?: number;
  }
) {
  const project = await f.addProject(input.key, input.key.toUpperCase());
  const { contractId, lineId } = await f.addContract({
    key: input.key,
    projectId: project.projectId,
    projectElementId: project.rootId,
    billingMethod: input.billingMethod,
    revenueMethod: "Percent Complete",
    materialHandlingPercent: null,
    ceilingAmount: input.ceilingAmount ?? null
  });
  await setEstimate(f, project.rootId, input.estimateAtCompletion);
  if (input.scheduledTotal !== undefined) {
    await addScheduledTotal(f, contractId, lineId, input.scheduledTotal);
  }
  return { project, lineId };
}

/** One schedule row (Planned unless `status` says otherwise): a Fixed
 *  line's contract value. */
async function addScheduledTotal(
  f: BillingCompany,
  contractId: string,
  lineId: string,
  amount: number,
  status: "Planned" | "Invoiced" = "Planned"
) {
  const invoice = await f.db
    .insertInto("customerContractInvoice")
    .values({
      companyId: f.companyId,
      customerContractId: contractId,
      invoiceDate: "2026-12-31",
      status,
      createdBy: f.userId
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await f.db
    .insertInto("customerContractInvoiceLine")
    .values({
      companyId: f.companyId,
      customerContractId: contractId,
      customerContractInvoiceId: invoice.id,
      customerContractLineId: lineId,
      periodStart: "2026-12-01",
      periodEnd: "2026-12-31",
      units: 1,
      unitPrice: amount,
      amount,
      createdBy: f.userId
    })
    .execute();
}

/** Sets a line's dates, as an amendment `end` and an added line do. */
async function setLineDates(
  f: BillingCompany,
  lineId: string,
  dates: { startDate: string; endDate: string | null }
) {
  await f.db
    .updateTable("customerContractLine")
    .set(dates)
    .where("id", "=", lineId)
    .where("companyId", "=", f.companyId)
    .execute();
}

/** Posts a Draft run in an accounting period of its month. */
async function postRun(
  f: BillingCompany,
  runId: string,
  month: { startDate: string; endDate: string }
) {
  const period = await f.db
    .insertInto("accountingPeriod")
    .values({ ...month, companyId: f.companyId, createdBy: f.userId })
    .returning("id")
    .executeTakeFirstOrThrow();
  return postRevenueRecognitionRun(f.db, {
    runId,
    companyId: f.companyId,
    userId: f.userId,
    periods: new Map([
      [
        month.endDate,
        { accountingPeriodId: period.id, postingDate: month.endDate }
      ]
    ]),
    dimensionIds: {}
  });
}

async function setEstimate(
  f: BillingCompany,
  projectElementId: string,
  estimateAtCompletion: number
) {
  await f.db
    .updateTable("projectElement")
    .set({ estimateAtCompletion })
    .where("id", "=", projectElementId)
    .where("companyId", "=", f.companyId)
    .execute();
}

/** One material cost on the billing element, in Project WIP. */
async function postCost(
  f: BillingCompany,
  project: { projectId: string; rootId: string },
  amount: number,
  postingDate: string
) {
  const [journalLineId] = await f.addJournalLines(
    [{ account: "wip", amount }],
    postingDate
  );
  const [row] = await f.post([
    {
      projectId: project.projectId,
      projectElementId: project.rootId,
      costType: "Material",
      amount,
      postingDate,
      journalLineId
    }
  ]);
  return row!;
}

async function month(f: BillingCompany, periodStart: string) {
  const row = await f.db
    .selectFrom("customerContractRevenue")
    .select([
      "amount",
      "earnedToDate",
      "estimateAtCompletion",
      "transactionPrice",
      "progress"
    ])
    .where("companyId", "=", f.companyId)
    .where("periodStart", "=", periodStart)
    .executeTakeFirstOrThrow();
  return {
    amount: Number(row.amount),
    earnedToDate: Number(row.earnedToDate),
    estimateAtCompletion: Number(row.estimateAtCompletion),
    transactionPrice: Number(row.transactionPrice),
    progress: Number(row.progress)
  };
}

/** The run's schedule rows as `type → Σ amount`. */
async function runTotals(f: BillingCompany, runId: string) {
  const rows = await f.db
    .selectFrom("revenueRecognitionRunLine as l")
    .innerJoin("revenueRecognitionSchedule as s", (join) =>
      join
        .onRef("s.id", "=", "l.scheduleId")
        .onRef("s.companyId", "=", "l.companyId")
    )
    .select(["s.type", "s.amount", "s.debitAccountId", "s.creditAccountId"])
    .where("l.runId", "=", runId)
    .where("l.companyId", "=", f.companyId)
    .execute();
  const totals: Record<string, number> = {};
  for (const row of rows) {
    totals[row.type] = (totals[row.type] ?? 0) + Number(row.amount);
  }
  return { totals, rows };
}

async function reliefs(f: BillingCompany) {
  return f.db
    .selectFrom("projectCostRelief")
    .select(["projectLedgerId", "amount"])
    .where("companyId", "=", f.companyId)
    .orderBy("projectLedgerId")
    .execute();
}

/** Deletes a Draft run the way `deleteRevenueRecognitionRun` does. */
async function deleteDraftRun(f: BillingCompany, runId: string) {
  await f.db.transaction().execute(async (trx) => {
    const lines = await trx
      .selectFrom("revenueRecognitionRunLine")
      .select("id")
      .where("runId", "=", runId)
      .where("companyId", "=", f.companyId)
      .execute();
    await trx
      .updateTable("revenueRecognitionSchedule")
      .set({ runLineId: null })
      .where("companyId", "=", f.companyId)
      .where(
        "runLineId",
        "in",
        lines.map((line) => line.id)
      )
      .execute();
    await trx
      .deleteFrom("revenueRecognitionRunLine")
      .where("runId", "=", runId)
      .where("companyId", "=", f.companyId)
      .execute();
    await trx
      .deleteFrom("revenueRecognitionRun")
      .where("id", "=", runId)
      .where("companyId", "=", f.companyId)
      .execute();
  });
}

test("Percent Complete recognizes price × progress and relieves the WIP cost", async ({
  db
}) => {
  const company = await createCompany(db);
  const { project } = await percentCompleteLine(company, {
    key: "pc1",
    billingMethod: "Cost Plus",
    estimateAtCompletion: 100000
  });
  await postCost(company, project, 25000, "2026-09-10");

  const runId = await propose(company, "2026-09-30");
  expect(await runOf(company, runId)).toEqual({
    status: "Draft",
    periodEnd: "2026-09-30"
  });
  const { totals, rows } = await runTotals(company, runId!);
  expect(totals).toEqual({ Accrual: 27000, "Cost Relief": 25000 });
  const relief = rows.find((row) => row.type === "Cost Relief")!;
  expect(relief.debitAccountId).toBe(company.account("cogs"));
  expect(relief.creditAccountId).toBe(company.account("wip"));

  expect(await month(company, "2026-09-01")).toEqual({
    amount: 27000,
    earnedToDate: 27000,
    estimateAtCompletion: 100000,
    transactionPrice: 108000,
    progress: 0.25
  });
});

test("the next month catches up to the new EAC and price", async ({ db }) => {
  const company = await createCompany(db);
  const { project } = await percentCompleteLine(company, {
    key: "pc2",
    billingMethod: "Cost Plus",
    estimateAtCompletion: 100000
  });
  await postCost(company, project, 25000, "2026-09-10");
  await propose(company, "2026-09-30");

  await postCost(company, project, 15000, "2026-10-05");
  await setEstimate(company, project.rootId, 120000);
  const runId = await propose(company, "2026-10-31");

  const { totals } = await runTotals(company, runId!);
  expect(totals).toEqual({ Accrual: 16200, "Cost Relief": 15000 });
  const october = await month(company, "2026-10-01");
  expect(october.amount).toBe(16200);
  expect(october.earnedToDate).toBe(43200);
  expect(october.transactionPrice).toBe(129600);
});

test("the ceiling caps the Cost Plus price", async ({ db }) => {
  const company = await createCompany(db);
  const { project } = await percentCompleteLine(company, {
    key: "pc3",
    billingMethod: "Cost Plus",
    estimateAtCompletion: 100000,
    ceilingAmount: 115000
  });
  await postCost(company, project, 25000, "2026-09-10");
  await propose(company, "2026-09-30");
  expect((await month(company, "2026-09-01")).transactionPrice).toBe(108000);

  await postCost(company, project, 15000, "2026-10-05");
  await setEstimate(company, project.rootId, 120000);
  await propose(company, "2026-10-31");
  expect((await month(company, "2026-10-01")).transactionPrice).toBe(115000);
});

test("a forecast loss is provided in full and released at completion", async ({
  db
}) => {
  const company = await createCompany(db);
  const { project } = await percentCompleteLine(company, {
    key: "pc4",
    billingMethod: "Fixed",
    estimateAtCompletion: 110000,
    scheduledTotal: 100000
  });
  await postCost(company, project, 44000, "2026-09-10");
  const september = await propose(company, "2026-09-30");

  const first = await runTotals(company, september!);
  expect(first.totals["Loss Provision"]).toBe(6000);
  const provision = first.rows.find((row) => row.type === "Loss Provision")!;
  expect(provision.debitAccountId).toBe(company.account("cogs"));
  expect(provision.creditAccountId).toBe(company.account("loss-provision"));
  expect(await month(company, "2026-09-01")).toMatchObject({
    amount: 40000,
    transactionPrice: 100000,
    progress: 0.4
  });

  await postCost(company, project, 66000, "2026-10-05");
  const october = await propose(company, "2026-10-31");
  const second = await runTotals(company, october!);
  expect(second.totals["Loss Provision"]).toBe(-6000);

  const balance = await company.db
    .selectFrom("revenueRecognitionSchedule")
    .select("amount")
    .where("companyId", "=", company.companyId)
    .where("type", "=", "Loss Provision")
    .execute();
  expect(balance.reduce((sum, row) => sum + Number(row.amount), 0)).toBe(0);
});

test("proposing a month again after deleting its Draft run relieves each ledger row once", async ({
  db
}) => {
  const company = await createCompany(db);
  const { project } = await percentCompleteLine(company, {
    key: "pc5",
    billingMethod: "Cost Plus",
    estimateAtCompletion: 100000
  });
  const first = await postCost(company, project, 10000, "2026-09-10");
  const second = await postCost(company, project, 15000, "2026-09-20");

  const runId = await propose(company, "2026-09-30");
  const before = await reliefs(company);
  // Sorted here: Postgres orders the ids by its collation, not by code point.
  expect(before.map((relief) => relief.projectLedgerId).sort()).toEqual(
    [first.id, second.id].sort()
  );

  await deleteDraftRun(company, runId!);
  const again = await propose(company, "2026-09-30");
  expect((await runTotals(company, again!)).totals).toEqual({
    Accrual: 27000,
    "Cost Relief": 25000
  });
  expect(await reliefs(company)).toEqual(before);
  const months = await company.db
    .selectFrom("customerContractRevenue")
    .select("amount")
    .where("companyId", "=", company.companyId)
    .execute();
  expect(months.map((row) => Number(row.amount))).toEqual([27000]);
});

test("a material issue to the Contract project is relieved from Project WIP", async ({
  db
}) => {
  const company = await createCompany(db);
  const { project } = await percentCompleteLine(company, {
    key: "pc7",
    billingMethod: "Cost Plus",
    estimateAtCompletion: 1000
  });
  const itemId = await company.addStockedItem("bolt", {
    quantity: 10,
    unitCost: 10
  });
  const issued = await invokePosting(
    handlesOf(company.ctx),
    "post-project-issue",
    {
      projectId: project.projectId,
      projectElementId: project.rootId,
      itemId,
      locationId: company.locationId,
      quantity: 5,
      direction: "Issue"
    },
    postProjectIssue
  );
  expect(issued.error).toBeNull();
  expect(issued.data?.cost).toBe(50);

  const ledger = await company.db
    .selectFrom("projectLedger")
    .select(["id", "journalLineId"])
    .where("companyId", "=", company.companyId)
    .where("documentType", "=", "Project Issue")
    .executeTakeFirstOrThrow();
  // The ledger row names the journal line that debits Project WIP.
  expect(
    await company.db
      .selectFrom("journalLine")
      .select(["accountId", sql<number>`"amount"::float`.as("amount")])
      .where("id", "=", ledger.journalLineId!)
      .where("companyId", "=", company.companyId)
      .executeTakeFirst()
  ).toEqual({ accountId: company.account("wip"), amount: 50 });

  // The issue posts today, so the run is for the current month.
  const periodEnd = endOfMonth(datetime.today("America/New_York")).toString();
  const runId = await propose(company, periodEnd);
  expect(await runOf(company, runId)).toEqual({ status: "Draft", periodEnd });
  const { totals, rows } = await runTotals(company, runId!);
  expect(totals["Cost Relief"]).toBe(50);
  const relief = rows.find((row) => row.type === "Cost Relief")!;
  expect(relief.debitAccountId).toBe(company.account("cogs"));
  expect(relief.creditAccountId).toBe(company.account("wip"));
  expect(await reliefs(company)).toEqual([
    { projectLedgerId: ledger.id, amount: expect.anything() }
  ]);
});

/** The month rows and schedule rows of a month, per line. */
async function monthRows(f: BillingCompany, periodStart: string) {
  const revenue = await f.db
    .selectFrom("customerContractRevenue")
    .select(["customerContractLineId", "amount"])
    .where("companyId", "=", f.companyId)
    .where("periodStart", "=", periodStart)
    .execute();
  const schedule = await f.db
    .selectFrom("revenueRecognitionSchedule")
    .select(["customerContractLineId", "type", "amount"])
    .where("companyId", "=", f.companyId)
    .where("periodStart", "=", periodStart)
    .execute();
  return {
    revenue: revenue.map((row) => ({
      lineId: row.customerContractLineId,
      amount: Number(row.amount)
    })),
    schedule: schedule.map((row) => ({
      lineId: row.customerContractLineId,
      type: row.type,
      amount: Number(row.amount)
    }))
  };
}

test("an ended Percent Complete line and its follow-on on one element each earn and relieve only the cost of their own dates", async ({
  db
}) => {
  const company = await createCompany(db);
  const project = await company.addProject("pcf", "PCF");
  const ended = await company.addContract({
    key: "pcf-ended",
    projectId: project.projectId,
    projectElementId: project.rootId,
    billingMethod: "Fixed",
    revenueMethod: "Percent Complete",
    materialHandlingPercent: null
  });
  const next = await company.addContract({
    key: "pcf-next",
    projectId: project.projectId,
    projectElementId: project.rootId,
    billingMethod: "Fixed",
    revenueMethod: "Percent Complete",
    materialHandlingPercent: null
  });
  await setLineDates(company, ended.lineId, {
    startDate: "2026-01-01",
    endDate: "2026-08-31"
  });
  await setLineDates(company, next.lineId, {
    startDate: "2026-09-01",
    endDate: null
  });
  await addScheduledTotal(company, ended.contractId, ended.lineId, 30000);
  await addScheduledTotal(company, next.contractId, next.lineId, 40000);
  await setEstimate(company, project.rootId, 30000);
  const august = await postCost(company, project, 6000, "2026-08-20");
  const september = await postCost(company, project, 12000, "2026-09-10");

  // No August run: both rows are unrelieved when September runs.
  const runId = await propose(company, "2026-09-30");
  expect(await runOf(company, runId)).toEqual({
    status: "Draft",
    periodEnd: "2026-09-30"
  });

  const relieved = await company.db
    .selectFrom("projectCostRelief as r")
    .innerJoin("revenueRecognitionSchedule as s", (join) =>
      join
        .onRef("s.id", "=", "r.revenueRecognitionScheduleId")
        .onRef("s.companyId", "=", "r.companyId")
    )
    .select(["r.projectLedgerId", "s.customerContractLineId"])
    .where("r.companyId", "=", company.companyId)
    .execute();
  expect(
    relieved
      .map((row) => [row.projectLedgerId, row.customerContractLineId])
      .sort()
  ).toEqual(
    [
      [august.id, ended.lineId],
      [september.id, next.lineId]
    ].sort()
  );

  // Each line's EAC leaves out the other line's cost: the ended line
  // 6,000 of 30,000 − 12,000; the follow-on 12,000 of 30,000 − 6,000.
  const { revenue } = await monthRows(company, "2026-09-01");
  expect(revenue.sort((a, b) => a.lineId!.localeCompare(b.lineId!))).toEqual(
    [
      { lineId: ended.lineId, amount: 10000 },
      { lineId: next.lineId, amount: 20000 }
    ].sort((a, b) => a.lineId.localeCompare(b.lineId))
  );
});

// Audit B2: the copy of a partly invoiced Fixed line schedules only what the
// old line had not billed, so the price is the chain's: billed + scheduled.
test("a change copy of a partly invoiced Fixed Percent Complete line is priced at the new price", async ({
  db
}) => {
  const company = await createCompany(db);
  const { project, lineId } = await percentCompleteLine(company, {
    key: "pcb",
    billingMethod: "Fixed",
    estimateAtCompletion: 100000
  });
  const line = await company.db
    .selectFrom("customerContractLine")
    .selectAll()
    .where("id", "=", lineId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  await addScheduledTotal(company, line.customerContractId, lineId, 100000);
  await postCost(company, project, 40000, "2026-09-10");
  await propose(company, "2026-09-30");
  expect((await month(company, "2026-09-01")).amount).toBe(40000);

  // The amendment: 50,000 of the old line was invoiced, its Planned rows
  // went, and the copy at 120,000 schedules the other 70,000.
  await company.db
    .deleteFrom("customerContractInvoiceLine")
    .where("customerContractLineId", "=", lineId)
    .where("companyId", "=", company.companyId)
    .execute();
  await addScheduledTotal(
    company,
    line.customerContractId,
    lineId,
    50000,
    "Invoiced"
  );
  const amendment = await company.db
    .insertInto("customerContractAmendment")
    .values({
      customerContractId: line.customerContractId,
      amendmentDate: "2026-10-01",
      contractType: "Expansion",
      reason: "Price change",
      companyId: company.companyId,
      createdBy: company.userId
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const copyId = `${lineId}-copy`;
  await company.db
    .insertInto("customerContractLine")
    .values({
      ...line,
      id: copyId,
      rate: 120000,
      amendmentId: amendment.id,
      amendsLineId: lineId,
      createdAt: undefined,
      updatedAt: undefined
    })
    .execute();
  await setLineDates(company, lineId, {
    startDate: "2026-01-01",
    endDate: "2025-12-31"
  });
  await addScheduledTotal(company, line.customerContractId, copyId, 70000);

  await postCost(company, project, 10000, "2026-10-05");
  await propose(company, "2026-10-31");

  // 50 % of 120,000 is 60,000 earned; 40,000 was recognized.
  const { revenue } = await monthRows(company, "2026-10-01");
  expect(revenue).toEqual([{ lineId: copyId, amount: 20000 }]);
});

test("an amendment's change copy of a Fixed Percent Complete line carries the replaced line's months on", async ({
  db
}) => {
  const company = await createCompany(db);
  const { project, lineId } = await percentCompleteLine(company, {
    key: "pca",
    billingMethod: "Fixed",
    estimateAtCompletion: 100000,
    scheduledTotal: 100000
  });
  const september = await postCost(company, project, 40000, "2026-09-10");
  await propose(company, "2026-09-30");
  expect((await month(company, "2026-09-01")).amount).toBe(40000);

  // The amendment `change` of a One-time line: the old line ends the day
  // before it starts, and the copy starts on the same day at a new price.
  const line = await company.db
    .selectFrom("customerContractLine")
    .selectAll()
    .where("id", "=", lineId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  const amendment = await company.db
    .insertInto("customerContractAmendment")
    .values({
      customerContractId: line.customerContractId,
      amendmentDate: "2026-10-01",
      contractType: "Expansion",
      reason: "Scope added",
      companyId: company.companyId,
      createdBy: company.userId
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const copyId = `${lineId}-copy`;
  await company.db
    .insertInto("customerContractLine")
    .values({
      ...line,
      id: copyId,
      amendmentId: amendment.id,
      amendsLineId: lineId,
      createdAt: undefined,
      updatedAt: undefined
    })
    .execute();
  await setLineDates(company, lineId, {
    startDate: "2026-01-01",
    endDate: "2025-12-31"
  });
  await addScheduledTotal(company, line.customerContractId, copyId, 120000);

  const october = await postCost(company, project, 10000, "2026-10-05");
  await propose(company, "2026-10-31");

  // 50 % of 120,000 is 60,000 earned; the replaced line recognized 40,000.
  const { revenue } = await monthRows(company, "2026-10-01");
  expect(revenue).toEqual([{ lineId: copyId, amount: 20000 }]);
  const relieved = await company.db
    .selectFrom("projectCostRelief as r")
    .innerJoin("revenueRecognitionSchedule as s", (join) =>
      join
        .onRef("s.id", "=", "r.revenueRecognitionScheduleId")
        .onRef("s.companyId", "=", "r.companyId")
    )
    .select(["r.projectLedgerId", "s.customerContractLineId"])
    .where("r.companyId", "=", company.companyId)
    .execute();
  expect(
    relieved
      .map((row) => [row.projectLedgerId, row.customerContractLineId])
      .sort()
  ).toEqual(
    [
      [september.id, lineId],
      [october.id, copyId]
    ].sort()
  );
});

test("running an earlier month after a later month has a row writes no revenue and no loss provision for it", async ({
  db
}) => {
  const company = await createCompany(db);
  const { project } = await percentCompleteLine(company, {
    key: "pco",
    billingMethod: "Fixed",
    estimateAtCompletion: 110000,
    scheduledTotal: 100000
  });
  await postCost(company, project, 44000, "2026-09-10");
  await postCost(company, project, 22000, "2026-10-10");

  // October first: 60 % complete, 60,000 earned, 4,000 of provision.
  await propose(company, "2026-10-31");
  const october = await monthRows(company, "2026-10-01");
  expect(october.revenue.map((row) => row.amount)).toEqual([60000]);
  expect(
    october.schedule
      .filter((row) => row.type === "Loss Provision")
      .map((row) => row.amount)
  ).toEqual([4000]);

  await propose(company, "2026-09-30");
  expect(await monthRows(company, "2026-09-01")).toEqual({
    revenue: [],
    schedule: []
  });
});

test("a second run in a month with no revenue books no more loss provision", async ({
  db
}) => {
  const company = await createCompany(db);
  await percentCompleteLine(company, {
    key: "pcl",
    billingMethod: "Fixed",
    estimateAtCompletion: 1200,
    scheduledTotal: 1000
  });
  const september = { startDate: "2026-09-01", endDate: "2026-09-30" };
  const first = await propose(company, september.endDate);
  expect((await runTotals(company, first!)).totals).toEqual({
    "Loss Provision": 200
  });
  await postRun(company, first!, september);

  await propose(company, september.endDate);
  const provisions = await company.db
    .selectFrom("revenueRecognitionSchedule")
    .select("amount")
    .where("companyId", "=", company.companyId)
    .where("type", "=", "Loss Provision")
    .execute();
  expect(provisions.map((row) => Number(row.amount))).toEqual([200]);
});

/** A Cost Plus line on a project's billing element, with these dates. */
async function costPlusLine(
  f: BillingCompany,
  key: string,
  identifier: string,
  dates: { startDate: string; endDate: string | null }
) {
  const project = await f.addProject(key, identifier);
  const { lineId } = await f.addContract({
    key,
    projectId: project.projectId,
    projectElementId: project.rootId,
    billingMethod: "Cost Plus",
    materialHandlingPercent: null
  });
  await setLineDates(f, lineId, dates);
  return { project, lineId };
}

test("Cost Plus bills no row posted before the line starts", async ({ db }) => {
  const company = await createCompany(db);
  const { project } = await costPlusLine(company, "cpstart", "CPS", {
    startDate: "2026-09-01",
    endDate: null
  });
  await postCost(company, project, 1000, "2026-08-15");
  const september = await postCost(company, project, 2000, "2026-09-10");

  await generateCostPlusItems(company.db, {
    companyId: company.companyId,
    userId: company.userId,
    through: "2026-09-30"
  });
  const items = await company.items(project.projectId);
  expect(
    items.map((item) => [item.projectLedgerId, Number(item.amount)])
  ).toEqual([[september.id, 2160]]);
});

test("Cost Plus never bills an unallowable row", async ({ db }) => {
  const company = await createCompany(db);
  const { project } = await costPlusLine(company, "cpuna", "CPU", {
    startDate: "2026-09-01",
    endDate: null
  });
  const cost = (amount: number, unallowable: boolean) => ({
    projectId: project.projectId,
    projectElementId: project.childId,
    costType: "Material" as const,
    amount,
    postingDate: "2026-09-10",
    unallowable
  });
  const [allowable] = await company.post([cost(1000, false), cost(3000, true)]);

  const result = await generateCostPlusItems(company.db, {
    companyId: company.companyId,
    userId: company.userId,
    through: "2026-09-30"
  });

  expect(result).toEqual({ generated: 1, gated: false });
  const items = await company.items(project.projectId);
  // 1,000 of cost plus the line's 8% fee.
  expect(
    items.map((item) => [item.projectLedgerId, Number(item.amount)])
  ).toEqual([[allowable!.id, 1080]]);
});

test("an ended Cost Plus line still bills a row of its own dates generated after it ends", async ({
  db
}) => {
  const company = await createCompany(db);
  const { project } = await costPlusLine(company, "cpend", "CPE", {
    startDate: "2026-01-01",
    endDate: "2026-08-31"
  });
  const august = await postCost(company, project, 1000, "2026-08-20");
  await postCost(company, project, 2000, "2026-09-10");

  await generateCostPlusItems(company.db, {
    companyId: company.companyId,
    userId: company.userId,
    through: "2026-09-30"
  });
  const items = await company.items(project.projectId);
  expect(
    items.map((item) => [item.projectLedgerId, Number(item.amount)])
  ).toEqual([[august.id, 1080]]);
});

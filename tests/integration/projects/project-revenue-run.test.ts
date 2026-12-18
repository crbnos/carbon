// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The revenue recognition run over Right to Invoice lines, end to end: a run
// that holds Cost Relief rows posts; an ended line and its follow-on on one
// billing element share no ledger row; an earlier month run after a later one
// recognizes nothing again. Audit `.ai/runs/2026-10-22-project-accounting-audit.md`
// (A1, A2, A3).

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

/** Material cost on the billing element in Project WIP, one row per entry. */
async function postMaterial(
  f: BillingCompany,
  project: { projectId: string; rootId: string },
  entries: { amount: number; postingDate: string }[]
) {
  const rows = [];
  for (const entry of entries) {
    const [journalLineId] = await f.addJournalLines(
      [{ account: "wip", amount: entry.amount }],
      entry.postingDate
    );
    const [row] = await f.post([
      {
        projectId: project.projectId,
        projectElementId: project.rootId,
        costType: "Material",
        amount: entry.amount,
        postingDate: entry.postingDate,
        journalLineId
      }
    ]);
    rows.push(row!);
  }
  return rows;
}

/** Each relieved ledger row with the line its Cost Relief row is on. */
async function reliefsByLine(f: BillingCompany) {
  const rows = await f.db
    .selectFrom("projectCostRelief as r")
    .innerJoin("revenueRecognitionSchedule as s", (join) =>
      join
        .onRef("s.id", "=", "r.revenueRecognitionScheduleId")
        .onRef("s.companyId", "=", "r.companyId")
    )
    .select(["r.projectLedgerId", "r.amount", "s.customerContractLineId"])
    .where("r.companyId", "=", f.companyId)
    .execute();
  return rows
    .map((row) => ({
      projectLedgerId: row.projectLedgerId,
      amount: Number(row.amount),
      lineId: row.customerContractLineId
    }))
    .sort((a, b) => a.projectLedgerId.localeCompare(b.projectLedgerId));
}

async function months(f: BillingCompany) {
  const rows = await f.db
    .selectFrom("customerContractRevenue")
    .select(["customerContractLineId", "periodStart", "amount"])
    .where("companyId", "=", f.companyId)
    .execute();
  return rows
    .map((row) => ({
      lineId: row.customerContractLineId,
      periodStart: String(row.periodStart),
      amount: Number(row.amount)
    }))
    .sort((a, b) =>
      `${a.periodStart}${a.lineId}`.localeCompare(`${b.periodStart}${b.lineId}`)
    );
}

test("a run holding a Cost Relief row posts, and its journal moves the cost from WIP to cost of goods sold", async ({
  db
}) => {
  const company = await createBillingCompany(db);

  await company.addAccounting();
  const project = await company.addProject("post", "P201");
  await company.addContract({
    key: "post",
    projectId: project.projectId,
    projectElementId: project.rootId,
    materialHandlingPercent: 0.25
  });
  await postMaterial(company, project, [
    { amount: 1600, postingDate: "2026-09-10" }
  ]);
  const runId = await propose(company, "2026-09-30");
  expect(await runOf(company, runId)).toEqual({
    status: "Draft",
    periodEnd: "2026-09-30"
  });

  const period = await db
    .insertInto("accountingPeriod")
    .values({
      startDate: "2026-09-01",
      endDate: "2026-09-30",
      companyId: company.companyId,
      createdBy: company.userId
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const posted = await postRevenueRecognitionRun(db, {
    runId: runId!,
    companyId: company.companyId,
    userId: company.userId,
    periods: new Map([
      [
        "2026-09-30",
        { accountingPeriodId: period.id, postingDate: "2026-09-30" }
      ]
    ]),
    dimensionIds: {}
  });

  const lines = await db
    .selectFrom("journalLine")
    .select(["accountId", "amount"])
    .where("journalId", "=", posted.journalId)
    .where("companyId", "=", company.companyId)
    .execute();
  const byAccount = (accountId: string) =>
    lines
      .filter((line) => line.accountId === accountId)
      .map((line) => Number(line.amount))
      .sort((a, b) => a - b);
  // Dr cost of goods sold / Cr Project WIP for the relieved cost.
  expect(byAccount(company.account("cogs"))).toEqual([1600]);
  expect(byAccount(company.account("wip"))).toEqual([-1600]);

  const relief = await db
    .selectFrom("revenueRecognitionSchedule")
    .select("status")
    .where("companyId", "=", company.companyId)
    .where("type", "=", "Cost Relief")
    .executeTakeFirstOrThrow();
  expect(relief.status).toBe("Posted");
});

test("an ended line and its follow-on on one billing element each recognize and relieve only the cost of their own dates", async ({
  db
}) => {
  const company = await createBillingCompany(db);

  await company.addAccounting();
  const project = await company.addProject("follow", "P202");
  const ended = await company.addContract({
    key: "ended",
    projectId: project.projectId,
    projectElementId: project.rootId,
    materialHandlingPercent: 0.1
  });
  const next = await company.addContract({
    key: "next",
    projectId: project.projectId,
    projectElementId: project.rootId,
    materialHandlingPercent: 0.1
  });
  await setLineDates(company, ended.lineId, {
    startDate: "2026-01-01",
    endDate: "2026-08-31"
  });
  await setLineDates(company, next.lineId, {
    startDate: "2026-09-01",
    endDate: null
  });
  const [august, september] = await postMaterial(company, project, [
    { amount: 1000, postingDate: "2026-08-20" },
    { amount: 2000, postingDate: "2026-09-10" }
  ]);

  // No August run: both rows are unrelieved when September runs.
  const runId = await propose(company, "2026-09-30");
  expect(await runOf(company, runId)).toEqual({
    status: "Draft",
    periodEnd: "2026-09-30"
  });

  expect(await reliefsByLine(company)).toEqual(
    [
      { projectLedgerId: august!.id, amount: 1000, lineId: ended.lineId },
      { projectLedgerId: september!.id, amount: 2000, lineId: next.lineId }
    ].sort((a, b) => a.projectLedgerId.localeCompare(b.projectLedgerId))
  );
  expect(await months(company)).toEqual(
    [
      { lineId: ended.lineId, periodStart: "2026-09-01", amount: 1100 },
      { lineId: next.lineId, periodStart: "2026-09-01", amount: 2200 }
    ].sort((a, b) => a.lineId.localeCompare(b.lineId))
  );
});

test("running an earlier month after a later month has a row recognizes nothing again", async ({
  db
}) => {
  const company = await createBillingCompany(db);

  await company.addAccounting();
  const project = await company.addProject("order", "P203");
  const { lineId } = await company.addContract({
    key: "order",
    projectId: project.projectId,
    projectElementId: project.rootId,
    materialHandlingPercent: 0.1
  });
  await postMaterial(company, project, [
    { amount: 1000, postingDate: "2026-09-10" },
    { amount: 2000, postingDate: "2026-10-10" }
  ]);

  // October first: its cumulative month covers September's work.
  const october = await propose(company, "2026-10-31");
  expect(await runOf(company, october)).toEqual({
    status: "Draft",
    periodEnd: "2026-10-31"
  });
  expect(await months(company)).toEqual([
    { lineId, periodStart: "2026-10-01", amount: 3300 }
  ]);

  await propose(company, "2026-09-30");
  expect(await months(company)).toEqual([
    { lineId, periodStart: "2026-10-01", amount: 3300 }
  ]);
  const september = await db
    .selectFrom("revenueRecognitionSchedule")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("periodStart", "=", "2026-09-01")
    .execute();
  expect(september).toEqual([]);
});

test("a single line owns the cost of its subtree posted before it started, so none is left in WIP", async ({
  db
}) => {
  const company = await createBillingCompany(db);

  await company.addAccounting();
  const project = await company.addProject("early", "P204");
  const { lineId } = await company.addContract({
    key: "early",
    projectId: project.projectId,
    projectElementId: project.rootId,
    materialHandlingPercent: 0.1
  });
  await setLineDates(company, lineId, {
    startDate: "2026-09-01",
    endDate: null
  });
  const [early, inside] = await postMaterial(company, project, [
    { amount: 1000, postingDate: "2026-08-20" },
    { amount: 2000, postingDate: "2026-09-10" }
  ]);

  const september = await propose(company, "2026-09-30");
  expect(await runOf(company, september)).toEqual({
    status: "Draft",
    periodEnd: "2026-09-30"
  });
  expect(await reliefsByLine(company)).toEqual(
    [
      { projectLedgerId: early!.id, amount: 1000, lineId },
      { projectLedgerId: inside!.id, amount: 2000, lineId }
    ].sort((a, b) => a.projectLedgerId.localeCompare(b.projectLedgerId))
  );
});

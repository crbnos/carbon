// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Closing a project (audit `.ai/runs/2026-10-22-project-accounting-audit.md`
// D11): a Contract project's Project WIP that no progress contract line
// owns moves to cost of goods sold in one journal, each ledger row once; a
// row a Right to Invoice line owns stays for the revenue run. Close refuses
// a project that still holds stock, has a borrow not paid back, or has an
// asset under construction.

import {
  type BillingCompany,
  createBillingCompany
} from "@tests/helpers/project-billing";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { proposeRevenueRecognitionRun } from "~/modules/accounting/accounting.service";
import { closeProject } from "~/modules/projects/projects.service";

type Project = { projectId: string; rootId: string; childId: string };

async function setStatus(
  f: BillingCompany,
  projectId: string,
  status: "Released" | "Technically Complete"
) {
  await f.db
    .updateTable("project")
    .set({ status })
    .where("id", "=", projectId)
    .where("companyId", "=", f.companyId)
    .execute();
}

/** A top-level element outside the billing element's subtree. */
async function addLooseElement(f: BillingCompany, project: Project) {
  const id = `${project.projectId}-loose`;
  const root = await f.db
    .selectFrom("projectElement")
    .select("stateId")
    .where("id", "=", project.rootId)
    .executeTakeFirstOrThrow();
  await f.db
    .insertInto("projectElement")
    .values({
      id,
      projectId: project.projectId,
      readableId: `${project.projectId}-3`,
      sequence: 3,
      type: "Task",
      name: "Unbilled work",
      isBilling: false,
      stateId: root.stateId,
      companyId: f.companyId,
      createdBy: f.userId
    })
    .execute();
  return id;
}

/** Labor on an element, debited to Project WIP. */
async function postLabor(
  f: BillingCompany,
  project: Project,
  elementId: string,
  {
    hours,
    amount,
    postingDate
  }: { hours: number; amount: number; postingDate: string }
) {
  const [journalLineId] = await f.addJournalLines(
    [{ account: "wip", amount }],
    postingDate
  );
  const [row] = await f.post([
    {
      projectId: project.projectId,
      projectElementId: elementId,
      costType: "Labor",
      quantity: hours,
      amount,
      laborCategoryId: f.laborCategoryId,
      postingDate,
      journalLineId
    }
  ]);
  return row!;
}

async function close(f: BillingCompany, projectId: string) {
  return closeProject(f.db, {
    id: projectId,
    companyId: f.companyId,
    updatedBy: f.userId
  });
}

/** The close journal's lines by account, natural-balance signed. */
async function journalLines(f: BillingCompany, journalId: string) {
  const lines = await f.db
    .selectFrom("journalLine")
    .select(["accountId", "amount", "documentType", "documentId"])
    .where("journalId", "=", journalId)
    .where("companyId", "=", f.companyId)
    .execute();
  return lines
    .map((line) => ({
      accountId: line.accountId,
      amount: Number(line.amount),
      documentType: line.documentType,
      documentId: line.documentId
    }))
    .sort((a, b) => a.amount - b.amount);
}

async function reliefs(f: BillingCompany) {
  const rows = await f.db
    .selectFrom("projectCostRelief")
    .select([
      "projectLedgerId",
      "amount",
      "journalId",
      "revenueRecognitionScheduleId"
    ])
    .where("companyId", "=", f.companyId)
    .execute();
  return rows
    .map((row) => ({
      projectLedgerId: row.projectLedgerId,
      amount: Number(row.amount),
      journalId: row.journalId,
      scheduled: row.revenueRecognitionScheduleId !== null
    }))
    .sort((a, b) => a.projectLedgerId.localeCompare(b.projectLedgerId));
}

test("closing a Contract project moves the WIP no contract line owns to cost of goods sold, each row once", async ({
  db
}) => {
  const company = await createBillingCompany(db);
  await company.addAccounting();
  const project = await company.addProject("close", "PC1");
  const first = await postLabor(company, project, project.childId, {
    hours: 10,
    amount: 600,
    postingDate: "2026-02-10"
  });
  await setStatus(company, project.projectId, "Technically Complete");

  const closed = await close(company, project.projectId);
  expect(closed.error).toBeNull();
  const journalId = closed.data!.journalId!;
  expect(journalId).toBeTruthy();
  expect(await journalLines(company, journalId)).toEqual([
    {
      accountId: company.account("wip"),
      amount: -600,
      documentType: "Project Close",
      documentId: project.projectId
    },
    {
      accountId: company.account("cogs"),
      amount: 600,
      documentType: "Project Close",
      documentId: project.projectId
    }
  ]);
  const journal = await db
    .selectFrom("journal")
    .select(["status", "sourceType"])
    .where("id", "=", journalId)
    .executeTakeFirstOrThrow();
  expect(journal.sourceType).toBe("Project Close");
  expect(journal.status).toBe("Posted");
  expect(await reliefs(company)).toEqual([
    { projectLedgerId: first.id, amount: 600, journalId, scheduled: false }
  ]);
  const status = await db
    .selectFrom("project")
    .select("status")
    .where("id", "=", project.projectId)
    .executeTakeFirstOrThrow();
  expect(status.status).toBe("Closed");

  // Reopened, 100.00 more, closed again: only the new row is relieved.
  await setStatus(company, project.projectId, "Released");
  const second = await postLabor(company, project, project.childId, {
    hours: 1,
    amount: 100,
    postingDate: "2026-03-10"
  });
  await setStatus(company, project.projectId, "Technically Complete");
  const again = await close(company, project.projectId);
  expect(again.error).toBeNull();
  const secondJournalId = again.data!.journalId!;
  expect(secondJournalId).not.toBe(journalId);
  expect(
    (await journalLines(company, secondJournalId)).map((line) => line.amount)
  ).toEqual([-100, 100]);
  expect(await reliefs(company)).toEqual(
    [
      { projectLedgerId: first.id, amount: 600, journalId, scheduled: false },
      {
        projectLedgerId: second.id,
        amount: 100,
        journalId: secondJournalId,
        scheduled: false
      }
    ].sort((a, b) => a.projectLedgerId.localeCompare(b.projectLedgerId))
  );

  // Nothing left: a third close posts no journal.
  await setStatus(company, project.projectId, "Technically Complete");
  const third = await close(company, project.projectId);
  expect(third.error).toBeNull();
  expect(third.data!.journalId).toBeNull();
});

test("a row a Right to Invoice line owns is left for the revenue run, which relieves it once", async ({
  db
}) => {
  const company = await createBillingCompany(db);

  await company.addAccounting();
  const project = await company.addProject("owned", "PC2");
  const looseId = await addLooseElement(company, project);
  await company.addContract({
    key: "owned",
    projectId: project.projectId,
    projectElementId: project.rootId,
    materialHandlingPercent: 0
  });
  const owned = await postLabor(company, project, project.childId, {
    hours: 5,
    amount: 500,
    postingDate: "2026-09-10"
  });
  const loose = await postLabor(company, project, looseId, {
    hours: 3,
    amount: 300,
    postingDate: "2026-09-10"
  });
  await setStatus(company, project.projectId, "Technically Complete");

  const closed = await close(company, project.projectId);
  expect(closed.error).toBeNull();
  const journalId = closed.data!.journalId!;
  expect(
    (await journalLines(company, journalId)).map((line) => line.amount)
  ).toEqual([-300, 300]);
  expect(await reliefs(company)).toEqual([
    { projectLedgerId: loose.id, amount: 300, journalId, scheduled: false }
  ]);

  const proposal = await proposeRevenueRecognitionRun(company.service, {
    periodEnd: "2026-09-30"
  });
  expect(
    await company.db
      .selectFrom("revenueRecognitionRun")
      .select(["status", sql<string>`"periodEnd"::text`.as("periodEnd")])
      .where("id", "=", proposal?.id ?? "")
      .where("companyId", "=", company.companyId)
      .executeTakeFirst()
  ).toEqual({ status: "Draft", periodEnd: "2026-09-30" });
  expect(await reliefs(company)).toEqual(
    [
      { projectLedgerId: loose.id, amount: 300, journalId, scheduled: false },
      {
        projectLedgerId: owned.id,
        amount: 500,
        journalId: null,
        scheduled: true
      }
    ].sort((a, b) => a.projectLedgerId.localeCompare(b.projectLedgerId))
  );
});

test("close refuses a project with project stock, a borrow not paid back, or an asset under construction", async ({
  db
}) => {
  const company = await createBillingCompany(db);
  await company.addAccounting();
  const stocked = await company.addProject("stocked", "PC4");
  const borrower = await company.addProject("borrower", "PC5");
  const lender = await company.addProject("lender", "PC6");
  const capital = await company.addProject("capital", "PC7");
  for (const project of [stocked, borrower, lender, capital]) {
    await setStatus(company, project.projectId, "Technically Complete");
  }
  const itemId = await company.addStockedItem("part", {
    quantity: 10,
    unitCost: 5
  });

  // Stock in the project's stripe.
  await db
    .insertInto("itemLedger")
    .values({
      postingDate: "2026-02-01",
      entryType: "Positive Adjmt.",
      itemId,
      locationId: company.locationId,
      quantity: 4,
      projectId: stocked.projectId,
      companyId: company.companyId,
      createdBy: company.userId
    })
    .execute();
  const stockRefusal = await close(company, stocked.projectId);
  expect(stockRefusal.error?.message).toMatch(/project stock/);

  // A borrow not paid back, from either side.
  const transfer = await db
    .insertInto("projectStockTransfer")
    .values({
      projectStockTransferId: "PST-1",
      type: "Borrow",
      status: "Posted",
      fromProjectId: lender.projectId,
      toProjectId: borrower.projectId,
      paybackDueDate: "2026-12-31",
      reason: "test",
      locationId: company.locationId,
      companyId: company.companyId,
      createdBy: company.userId
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const line = await db
    .insertInto("projectStockTransferLine")
    .values({
      projectStockTransferId: transfer.id,
      itemId,
      quantity: 1,
      companyId: company.companyId,
      createdBy: company.userId
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db
    .insertInto("projectBorrow")
    .values({
      borrowerProjectId: borrower.projectId,
      lenderProjectId: lender.projectId,
      projectStockTransferLineId: line.id,
      itemId,
      locationId: company.locationId,
      quantity: 1,
      borrowedUnitCost: 5,
      paybackDueDate: "2026-12-31",
      companyId: company.companyId,
      createdBy: company.userId
    })
    .execute();
  for (const project of [borrower, lender]) {
    const borrowRefusal = await close(company, project.projectId);
    expect(borrowRefusal.error?.message).toMatch(/not paid back/);
  }

  // A capital project's asset still under construction.
  const assetClass = await db
    .insertInto("fixedAssetClass")
    .values({
      name: "CIP",
      assetAccountId: company.account("wip"),
      accumulatedDepreciationAccountId: company.account("wip"),
      depreciationExpenseAccountId: company.account("expense"),
      gainOnDisposalAccountId: company.account("sales"),
      lossOnDisposalAccountId: company.account("expense"),
      writeDownAccountId: company.account("expense"),
      writeOffAccountId: company.account("expense"),
      companyId: company.companyId,
      createdBy: company.userId
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const asset = await db
    .insertInto("fixedAsset")
    .values({
      fixedAssetId: "FA-1",
      fixedAssetClassId: assetClass.id,
      name: "Test stand",
      status: "Under Construction",
      companyId: company.companyId,
      createdBy: company.userId
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db
    .updateTable("project")
    .set({
      costTreatment: "Capitalize",
      fixedAssetClassId: assetClass.id,
      fixedAssetId: asset.id
    })
    .where("id", "=", capital.projectId)
    .where("companyId", "=", company.companyId)
    .execute();
  const assetRefusal = await close(company, capital.projectId);
  expect(assetRefusal.error?.message).toMatch(/under construction/);

  // None of them closed.
  const statuses = await db
    .selectFrom("project")
    .select("status")
    .where("companyId", "=", company.companyId)
    .where("id", "in", [
      stocked.projectId,
      borrower.projectId,
      lender.projectId,
      capital.projectId
    ])
    .execute();
  expect(statuses.every((row) => row.status === "Technically Complete")).toBe(
    true
  );
});

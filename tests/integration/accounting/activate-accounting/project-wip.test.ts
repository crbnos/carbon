// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Project and service cost on the WIP control account that no job holds gets
// one opening item: its lines before the cutover, less the Cost Relief rows
// before it that credit the account (the enable posts those with no journal).

import {
  getMigrationClearing,
  saveOpeningTrialBalance
} from "@carbon/database/accounting-cutover-reads";
import {
  type UnbookedCompany,
  glBalance,
  createUnbookedCompany
} from "@tests/helpers/accounting-activation";
import { USER, unwrap, seedBatch } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { activateAccounting } from "~/modules/accounting/accounting.service";
import { invokePosting } from "~/modules/shared/shared.service";

/** A Contract project whose Project WIP is the WIP account, charged 100.00
 *  before the cutover, with 30.00 of it relieved by a Cost Relief row the
 *  revenue run planned before the cutover. */
async function projectCostBeforeCutover(company: UnbookedCompany) {
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("accountDefault")
      .set({
        projectWorkInProgressAccount: company.account("wip"),
        scrapAccount: company.account("scrap")
      })
      .where("companyId", "=", company.companyId)
      .execute();
    const project = await trx
      .insertInto("project")
      .values({
        name: "Contract",
        costTreatment: "Contract",
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const journal = await trx
      .insertInto("journal")
      .values({
        journalEntryId: `${company.prefix}-JE-PI`,
        description: "Project Issue",
        postingDate: company.beforeCutover,
        sourceType: "Project Issue",
        status: "Provisional",
        accountingPeriodId: null,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const line = {
      journalId: journal.id,
      quantity: 0,
      documentType: "Project Issue" as const,
      documentId: project.id,
      companyId: company.companyId,
      createdBy: USER
    };
    await trx
      .insertInto("journalLine")
      .values([
        {
          ...line,
          accountId: company.account("wip"),
          description: "Project WIP",
          amount: 100,
          journalLineReference: `${company.prefix}-pi-wip`
        },
        {
          ...line,
          accountId: company.account("inventory"),
          description: "Inventory",
          amount: -100,
          journalLineReference: `${company.prefix}-pi-inv`
        }
      ])
      .execute();
    await trx
      .insertInto("revenueRecognitionSchedule")
      .values({
        type: "Cost Relief",
        status: "Planned",
        periodStart: company.beforeCutover,
        periodEnd: company.beforeCutover,
        scheduledDate: company.beforeCutover,
        amount: 30,
        debitAccountId: company.account("cogs"),
        creditAccountId: company.account("wip"),
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
}

test("project cost on the WIP account before the cutover opens as one WIP item", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await projectCostBeforeCutover(company);
  const args = {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  };

  // The prior system holds the 70.00 still in WIP.
  await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: company.account("wip"), debit: 70, credit: 0 },
      { accountId: company.account("retained-earnings"), debit: 0, credit: 70 }
    ]
  });
  const clearing = await getMigrationClearing(db, args);
  expect(
    clearing.items
      .filter((item) => item.accountId === company.account("wip"))
      .map((item) => [item.documentId, item.amount])
  ).toEqual([[null, 70]]);
  expect(clearing.total).toBe(0);
  expect(
    clearing.rows.find((row) => row.accountId === company.account("wip"))
      ?.difference
  ).toBe(0);

  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "activate-accounting",
      { ...args, confirmation: company.companyName },
      activateAccounting
    )
  );
  expect(await glBalance(company, "wip")).toBe(70);
});

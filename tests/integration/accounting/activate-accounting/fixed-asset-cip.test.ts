// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An asset under construction at the cutover opens at its cost then, on its
// construction-in-progress class. Its cost and capitalization after the
// cutover reach the books through their own promoted journals, not twice.

import {
  getCutoverFixedAssets,
  getMigrationClearing,
  saveOpeningTrialBalance
} from "@carbon/database/accounting-cutover-reads";
import { GL_JOURNAL_STATUSES } from "@carbon/database/accounting-posting";
import {
  type UnbookedCompany,
  glBalance,
  createUnbookedCompany
} from "@tests/helpers/accounting-activation";
import { USER, unwrap, seedBatch } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  activateAccounting,
  postAssetTransfer
} from "~/modules/accounting/accounting.service";
import { invokePosting } from "~/modules/shared/shared.service";

/** A construction-in-progress class on its own account, an in-service class,
 *  and one asset under construction since before the cutover. */
async function assetUnderConstruction(company: UnbookedCompany) {
  const cipAccountId = `${company.prefix}-cip`;
  const cipClassId = `${company.prefix}-cip-class`;
  const machineryClassId = `${company.prefix}-machinery`;
  const assetId = `${company.prefix}-asset`;
  await seedBatch(company, async (trx) => {
    await trx
      .updateTable("accountDefault")
      .set({ scrapAccount: company.account("scrap") })
      .where("companyId", "=", company.companyId)
      .execute();
    await trx
      .insertInto("sequence")
      .values({
        table: "fixedAssetTransfer",
        name: "Fixed Asset Transfer",
        prefix: "FAT",
        companyId: company.companyId
      })
      .execute();
    await trx
      .insertInto("account")
      .values({
        id: cipAccountId,
        name: "cip",
        class: "Asset",
        incomeBalance: "Balance Sheet",
        companyGroupId: company.groupId,
        createdBy: USER
      })
      .execute();
    const classAccounts = {
      accumulatedDepreciationAccountId: company.account(
        "accumulated-depreciation"
      ),
      depreciationExpenseAccountId: company.account("depreciation"),
      lossOnDisposalAccountId: company.account("loss-on-disposal"),
      gainOnDisposalAccountId: company.account("sales"),
      writeOffAccountId: company.account("loss-on-disposal"),
      writeDownAccountId: company.account("loss-on-disposal"),
      companyId: company.companyId,
      createdBy: USER
    };
    await trx
      .insertInto("fixedAssetClass")
      .values([
        {
          ...classAccounts,
          id: cipClassId,
          name: "Construction in Progress",
          isConstructionInProgress: true,
          assetAccountId: cipAccountId
        },
        {
          ...classAccounts,
          id: machineryClassId,
          name: "Machinery",
          assetAccountId: company.account("fixed-assets")
        }
      ])
      .execute();
    await trx
      .insertInto("fixedAsset")
      .values({
        id: assetId,
        fixedAssetId: "FA-CIP",
        name: "Test cell",
        fixedAssetClassId: cipClassId,
        status: "Under Construction",
        acquisitionCost: 0,
        acquisitionDate: company.beforeCutover,
        depreciationStartDate: company.beforeCutover,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return { cipAccountId, cipClassId, machineryClassId, assetId };
}

/** A construction cost on the asset, with its Provisional journal (Dr the
 *  construction-in-progress account / Cr the filler account). */
async function addCipCost(
  company: UnbookedCompany,
  args: { assetId: string; cipAccountId: string; amount: number; date: string }
) {
  await seedBatch(company, async (trx) => {
    const journal = await trx
      .insertInto("journal")
      .values({
        journalEntryId: `${company.prefix}-JE-${args.date}`,
        description: "Construction cost",
        postingDate: args.date,
        sourceType: "Purchase Invoice",
        status: "Provisional",
        accountingPeriodId: null,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("journalLine")
      .values(
        [
          [args.cipAccountId, args.amount],
          [company.account("filler"), -args.amount]
        ].map(([accountId, amount], index) => ({
          journalId: journal.id,
          accountId: accountId as string,
          description: "Construction cost",
          amount: amount as number,
          quantity: 0,
          journalLineReference: `${company.prefix}-${args.date}-${index}`,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
    await trx
      .insertInto("fixedAssetCipCost")
      .values({
        fixedAssetId: args.assetId,
        sourceType: "Manual",
        amount: args.amount,
        costDate: args.date,
        journalId: journal.id,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("fixedAsset")
      .set({ acquisitionCost: sql`"acquisitionCost" + ${args.amount}` })
      .where("id", "=", args.assetId)
      .where("companyId", "=", company.companyId)
      .execute();
  });
}

async function balanceOf(company: UnbookedCompany, accountId: string) {
  const row = await company.db
    .selectFrom("journalLine as line")
    .innerJoin("journal", (join) =>
      join
        .onRef("journal.id", "=", "line.journalId")
        .onRef("journal.companyId", "=", "line.companyId")
    )
    .select(sql<number>`coalesce(sum("line"."amount"), 0)`.as("balance"))
    .where("line.companyId", "=", company.companyId)
    .where("line.accountId", "=", accountId)
    .where("journal.status", "in", [...GL_JOURNAL_STATUSES])
    .executeTakeFirstOrThrow();
  return Number(row.balance);
}

test("a construction cost and a capitalization after the cutover are not counted twice", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  const { cipAccountId, cipClassId, machineryClassId, assetId } =
    await assetUnderConstruction(company);
  await addCipCost(company, {
    assetId,
    cipAccountId,
    amount: 100,
    date: company.beforeCutover
  });
  // After the cutover: 40.00 more, then the asset goes into service.
  await addCipCost(company, {
    assetId,
    cipAccountId,
    amount: 40,
    date: company.today
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-asset-transfer",
      {
        type: "capitalizeCip",
        fixedAssetId: assetId,
        toClassId: machineryClassId,
        inServiceDate: company.today
      },
      postAssetTransfer
    )
  );

  const args = {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  };
  // At the cutover the asset held 100.00 on its construction class.
  expect(
    (await getCutoverFixedAssets(db, args)).map((asset) => ({
      id: asset.id,
      fixedAssetClassId: asset.fixedAssetClassId,
      cost: asset.cost,
      assetAccountId: asset.assetAccountId
    }))
  ).toEqual([
    {
      id: assetId,
      fixedAssetClassId: cipClassId,
      cost: 100,
      assetAccountId: cipAccountId
    }
  ]);

  await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: cipAccountId, debit: 100, credit: 0 },
      { accountId: company.account("retained-earnings"), debit: 0, credit: 100 }
    ]
  });
  expect((await getMigrationClearing(db, args)).total).toBe(0);
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "activate-accounting",
      { ...args, confirmation: company.companyName },
      activateAccounting
    )
  );

  // The opening 100.00, the 40.00 after it, then the capitalization's
  // 140.00 out to the in-service class.
  expect(await balanceOf(company, cipAccountId)).toBe(0);
  expect(await glBalance(company, "fixed-assets")).toBe(140);
});

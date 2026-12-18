// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The enable's re-cost of a Project Issue changes the project's cost with it:
// a projectLedger adjustment row on the re-cost journal's project line, and
// for a Capitalize project a CIP row on the asset the issue builds.

import {
  addReleasedProject,
  enableWithStockAtTen,
  type UnbookedCompany,
  moveBeforeCutover,
  receiveFiveParts,
  createUnbookedCompany
} from "@tests/helpers/accounting-activation";
import { USER, unwrap, seedBatch } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { postProjectIssue } from "~/modules/projects/projects.service";
import { invokePosting } from "~/modules/shared/shared.service";

/** An asset under construction in a construction-in-progress class on the
 *  WIP account. */
async function assetUnderConstruction(company: UnbookedCompany) {
  const classId = `${company.prefix}-cip-class`;
  const assetId = `${company.prefix}-asset`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("fixedAssetClass")
      .values({
        id: classId,
        name: "Construction in Progress",
        isConstructionInProgress: true,
        assetAccountId: company.account("fixed-assets"),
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
      })
      .execute();
    await trx
      .insertInto("fixedAsset")
      .values({
        id: assetId,
        fixedAssetId: "FA-CIP",
        name: "Test cell",
        fixedAssetClassId: classId,
        status: "Under Construction",
        acquisitionCost: 0,
        acquisitionDate: company.today,
        depreciationStartDate: company.today,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return { classId, assetId };
}

test("the re-cost of a Capitalize project's issue adjusts its ledger and its asset", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  // 5 at 8.00 and 5 at 12.00 before the cutover; it opens 10 at 10.00.
  await receiveFiveParts(company, { id: "po-1", unitPrice: 8 });
  await receiveFiveParts(company, { id: "po-2", unitPrice: 12 });
  await moveBeforeCutover(company);
  const { classId, assetId } = await assetUnderConstruction(company);
  const { projectId, elementId } = await addReleasedProject(company, {
    costTreatment: "Capitalize",
    fixedAssetId: assetId,
    fixedAssetClassId: classId
  });

  // After the cutover 5 go to the project from the 8.00 layer: 40.00.
  const issued = unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-project-issue",
      {
        projectId,
        projectElementId: elementId,
        itemId: company.partId,
        locationId: company.locationId,
        quantity: 5,
        direction: "Issue"
      },
      postProjectIssue
    )
  );
  expect(issued.cost).toBe(40);

  await enableWithStockAtTen(company);

  // Against the opening layer the 5 cost 50.00: the issue and a 10.00
  // adjustment on the re-cost journal's project line.
  const ledger = await db
    .selectFrom("projectLedger as pl")
    .leftJoin("journalLine as line", (join) =>
      join
        .onRef("line.id", "=", "pl.journalLineId")
        .onRef("line.companyId", "=", "pl.companyId")
    )
    .leftJoin("journal", (join) =>
      join
        .onRef("journal.id", "=", "line.journalId")
        .onRef("journal.companyId", "=", "line.companyId")
    )
    .select([
      "pl.projectElementId",
      "pl.costType",
      "pl.documentId",
      "pl.quantity",
      "pl.amount",
      "line.accountId",
      "journal.description"
    ])
    .where("pl.companyId", "=", company.companyId)
    .orderBy("pl.amount", "desc")
    .execute();
  expect(
    ledger.map((row) => ({
      ...row,
      quantity: Number(row.quantity),
      amount: Number(row.amount)
    }))
  ).toEqual([
    {
      projectElementId: elementId,
      costType: "Material",
      documentId: issued.itemLedgerId,
      quantity: 5,
      amount: 40,
      accountId: company.account("fixed-assets"),
      description: expect.stringContaining("Issue to Project")
    },
    {
      projectElementId: elementId,
      costType: "Material",
      documentId: issued.itemLedgerId,
      quantity: 0,
      amount: 10,
      accountId: company.account("fixed-assets"),
      description: "Cutover recost"
    }
  ]);

  const cip = await db
    .selectFrom("fixedAssetCipCost")
    .select(["amount", "sourceDocumentId", "postCapitalization"])
    .where("companyId", "=", company.companyId)
    .where("fixedAssetId", "=", assetId)
    .orderBy("amount", "desc")
    .execute();
  expect(cip.map((row) => ({ ...row, amount: Number(row.amount) }))).toEqual([
    {
      amount: 40,
      sourceDocumentId: issued.itemLedgerId,
      postCapitalization: false
    },
    {
      amount: 10,
      sourceDocumentId: issued.itemLedgerId,
      postCapitalization: false
    }
  ]);
  const asset = await db
    .selectFrom("fixedAsset")
    .select("acquisitionCost")
    .where("id", "=", assetId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(Number(asset.acquisitionCost)).toBe(50);
});

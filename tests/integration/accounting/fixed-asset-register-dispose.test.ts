// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Registering a Draft fixed asset posts its acquisition journal and makes it
// Active; scrapping an Active one posts its net book value to loss on
// disposal and makes it Disposed. A refused posting leaves the asset and the
// ledger as they were.

import {
  type Company,
  expectPostedJournals,
  expectProvisionalJournals,
  journalLinesOf,
  newJournals,
  stampCutover,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import {
  disposeFixedAsset,
  registerFixedAsset
} from "~/modules/accounting/accounting.server";

/** An asset of 1000 in a Machinery class: asset account `filler`,
 *  accumulated depreciation `wip`, loss on disposal `scrap`. */
async function addAsset(company: Company, status: "Draft" | "Active") {
  const { prefix, companyId, account } = company;
  const fixedAssetClassId = `${prefix}-class`;
  const id = `${prefix}-asset`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("fixedAssetClass")
      .values({
        id: fixedAssetClassId,
        name: "Machinery",
        assetAccountId: account("filler"),
        accumulatedDepreciationAccountId: account("wip"),
        depreciationExpenseAccountId: account("supplies"),
        writeOffAccountId: account("supplies"),
        writeDownAccountId: account("supplies"),
        gainOnDisposalAccountId: account("supplies"),
        lossOnDisposalAccountId: account("scrap"),
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("fixedAsset")
      .values({
        id,
        fixedAssetId: `${prefix}-FA-1`,
        name: "Press",
        fixedAssetClassId,
        status,
        acquisitionCost: status === "Active" ? 1000 : 0,
        companyId,
        createdBy: USER
      })
      .execute();
  });
  return id;
}

const assetOf = (company: Company, id: string) =>
  company.db
    .selectFrom("fixedAsset")
    .select(["status", "acquisitionDate"])
    .where("id", "=", id)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();

const disposalsOf = async (company: Company) =>
  (
    await company.db
      .selectFrom("fixedAssetDisposal")
      .select([
        "disposalMethod",
        "saleProceeds",
        "netBookValueAtDisposal",
        "gainLoss"
      ])
      .where("companyId", "=", company.companyId)
      .execute()
  ).map((row) => ({
    disposalMethod: row.disposalMethod,
    saleProceeds: Number(row.saleProceeds),
    netBookValueAtDisposal: Number(row.netBookValueAtDisposal),
    gainLoss: Number(row.gainLoss)
  }));

describe("registering a fixed asset", () => {
  test("posts the acquisition against retained earnings and makes the asset Active", async ({
    as,
    company
  }) => {
    const id = await addAsset(company, "Draft");
    let result: Awaited<ReturnType<typeof registerFixedAsset>> | undefined;

    // The company has no cutover: the journal is Provisional.
    const journals = await newJournals(company, async () => {
      result = await registerFixedAsset(as.system(), {
        fixedAssetId: id,
        acquisitionCost: 1000,
        acquisitionDate: company.today,
        accumulatedDepreciation: 0,
        depreciationStartDate: company.today
      });
    });

    expect(result).toBeOk({ fixedAssetId: id });
    await expectProvisionalJournals(company, journals, "Manual");
    // Dr the asset account 1000, Cr retained earnings 1000, each stored in
    // its account's natural balance.
    expect(await journalLinesOf(company, journals)).toMatchObject([
      { accountId: company.account("filler"), amount: 1000 },
      { accountId: company.account("retained-earnings"), amount: 1000 }
    ]);
    expect(await assetOf(company, id)).toEqual({
      status: "Active",
      acquisitionDate: company.today
    });
  });

  test("refuses more accumulated depreciation than the cost, and the asset stays Draft", async ({
    as,
    company
  }) => {
    const id = await addAsset(company, "Draft");
    let result: Awaited<ReturnType<typeof registerFixedAsset>> | undefined;

    const journals = await newJournals(company, async () => {
      result = await registerFixedAsset(as.system(), {
        fixedAssetId: id,
        acquisitionCost: 1000,
        acquisitionDate: company.today,
        accumulatedDepreciation: 1500,
        depreciationStartDate: company.today
      });
    });

    expect(result).toBeRefused({
      category: "rule",
      message: "Accumulated depreciation cannot exceed the acquisition cost"
    });
    expect(journals).toEqual([]);
    expect(await assetOf(company, id)).toEqual({
      status: "Draft",
      acquisitionDate: null
    });
  });
});

describe("scrapping a fixed asset", () => {
  test("refuses a disposal date in the year 25, and the asset stays Active", async ({
    as,
    company
  }) => {
    await stampCutover(company);
    const id = await addAsset(company, "Active");
    let result: Awaited<ReturnType<typeof disposeFixedAsset>> | undefined;

    const journals = await newJournals(company, async () => {
      result = await disposeFixedAsset(as.system(), {
        fixedAssetId: id,
        disposalDate: "0025-12-16"
      });
    });

    expect(result).toBeRefused({
      category: "rule",
      message:
        "The year 25 is before 1900. Check the date and enter all four digits of the year."
    });
    expect(journals).toEqual([]);
    expect((await assetOf(company, id)).status).toBe("Active");
  });

  test("posts its whole net book value to loss on disposal and makes it Disposed", async ({
    as,
    company
  }) => {
    const periodId = await stampCutover(company);
    const id = await addAsset(company, "Active");
    let result: Awaited<ReturnType<typeof disposeFixedAsset>> | undefined;

    const journals = await newJournals(company, async () => {
      result = await disposeFixedAsset(as.system(), {
        fixedAssetId: id,
        disposalDate: company.today
      });
    });

    expect(result).toBeOk({ fixedAssetId: id });
    await expectPostedJournals(company, journals, "Asset Disposal", periodId);
    // Dr loss on disposal 1000, Cr the asset account 1000.
    expect(await journalLinesOf(company, journals)).toMatchObject([
      { accountId: company.account("filler"), amount: -1000 },
      { accountId: company.account("scrap"), amount: 1000 }
    ]);
    expect((await assetOf(company, id)).status).toBe("Disposed");
    expect(await disposalsOf(company)).toEqual([
      {
        disposalMethod: "Scrapping",
        saleProceeds: 0,
        netBookValueAtDisposal: 1000,
        gainLoss: -1000
      }
    ]);
  });

  test("is refused before the accounting cutover, and the asset stays Active", async ({
    as,
    company
  }) => {
    // An open period for the month, and no cutover.
    await seedBatch(company, (trx) =>
      trx
        .insertInto("accountingPeriod")
        .values({
          id: `${company.prefix}-period`,
          startDate: company.cutoverDate,
          endDate: company.periodEnd,
          fiscalYear: company.fiscalYear,
          periodNumber: company.periodNumber,
          status: "Active",
          closeStatus: "Open",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute()
    );
    const id = await addAsset(company, "Active");
    let result: Awaited<ReturnType<typeof disposeFixedAsset>> | undefined;

    const journals = await newJournals(company, async () => {
      result = await disposeFixedAsset(as.system(), {
        fixedAssetId: id,
        disposalDate: company.today
      });
    });

    expect(result).toBeRefused({
      category: "rule",
      message:
        "Set up accounting before you post journals, runs or period closes."
    });
    expect(journals).toEqual([]);
    expect((await assetOf(company, id)).status).toBe("Active");
    expect(await disposalsOf(company)).toEqual([]);
  });
});

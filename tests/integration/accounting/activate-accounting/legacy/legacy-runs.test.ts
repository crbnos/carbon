// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Legacy asset and revenue runs dated on or after the cutover (spec section
// 5a). Their journals existed and the reset deleted them, leaving the runs
// Posted with no journal. The enable writes them again, and the opening
// balance is as of the day before the cutover, so nothing after it counts
// twice: the accumulated depreciation account equals the register, and
// deferred revenue nets to the rows still to recognize.

import {
  getCutoverFixedAssets,
  getCutoverOpenItems,
  getMigrationClearing,
  saveOpeningTrialBalance,
  updateCutoverAccumulatedDepreciation
} from "@carbon/database/accounting-cutover-reads";
import { round } from "@carbon/database/precision";
import { endOfMonth, parseDate } from "@internationalized/date";
import {
  type UnbookedCompany,
  glBalance,
  journaledFamilies,
  legacyDocumentCounts,
  moveBeforeCutover,
  createUnbookedCompany
} from "@tests/helpers/accounting-activation";
import { USER, unwrap, seed, seedBatch } from "@tests/helpers/company";
import { journalHeader } from "@tests/helpers/database";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { activateAccounting } from "~/modules/accounting/accounting.service";
import { postShipment } from "~/modules/inventory/inventory.service";
import { postSalesInvoice } from "~/modules/invoicing/invoicing.service";
import { invokePosting, invokeCreate } from "~/modules/shared/shared.service";
test("enabling accounting writes legacy depreciation and scrap journals again, and the opening takes out the depreciation after the cutover", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  const { classId, assets, runs } = await legacyAssets(company);
  // An accounting integration was connected before the reset.
  await seedBatch({ db }, async (trx) => {
    await trx
      .insertInto("companyIntegration")
      .values({
        id: "xero",
        companyId: company.companyId,
        active: true,
        metadata: {},
        updatedBy: USER
      })
      .execute();
  });

  const args = {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  };

  // The wizard: the accumulated depreciation the day before the cutover.
  // The scrapped asset is on the books then; the asset sold before the
  // reset leaves with no journal, so it is not.
  expect(
    (await getCutoverFixedAssets(db, args)).map((asset) => ({
      id: asset.id,
      status: asset.status,
      cost: asset.cost,
      accumulatedDepreciation: asset.accumulatedDepreciation
    }))
  ).toEqual([
    {
      id: assets.active,
      status: "Active",
      cost: 1200,
      accumulatedDepreciation: 200
    },
    {
      id: assets.scrapped,
      status: "Disposed",
      cost: 600,
      accumulatedDepreciation: 150
    }
  ]);
  // A saved value is the day before the cutover too; the asset keeps the
  // run after the cutover on top of it.
  expect(
    await updateCutoverAccumulatedDepreciation(db, {
      ...args,
      fixedAssetId: assets.active,
      accumulatedDepreciation: 250,
      userId: USER
    })
  ).toEqual({ id: assets.active, accumulatedDepreciation: 250 });
  expect(await assetAccumulated(company, assets.active)).toBe(350);
  await updateCutoverAccumulatedDepreciation(db, {
    ...args,
    fixedAssetId: assets.active,
    accumulatedDepreciation: 200,
    userId: USER
  });
  expect(await assetAccumulated(company, assets.active)).toBe(300);
  await expect(
    updateCutoverAccumulatedDepreciation(db, {
      ...args,
      fixedAssetId: assets.scrapped,
      accumulatedDepreciation: 100,
      userId: USER
    })
  ).rejects.toThrow("disposal cleared");

  await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: company.account("fixed-assets"), debit: 1800, credit: 0 },
      {
        accountId: company.account("accumulated-depreciation"),
        debit: 0,
        credit: 350
      },
      {
        accountId: company.account("retained-earnings"),
        debit: 0,
        credit: 1450
      }
    ]
  });
  expect((await getMigrationClearing(db, args)).total).toBe(0);

  // The wizard counts the runs before the enable journals them.
  const counted = await legacyDocumentCounts(company);
  const result = unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "activate-accounting",
      {
        ...args,
        confirmation: company.companyName
      },
      activateAccounting
    )
  );
  expect(journaledFamilies(result.legacyJournals)).toEqual(counted);
  expect(result.legacyJournals).toMatchObject({
    depreciationRuns: 1,
    assetDisposals: 1,
    revenueRecognitionRuns: 0
  });

  // Only the run line after the cutover of an asset still on the books.
  const lines = await db
    .selectFrom("depreciationRunLine")
    .select(["id", "journalId"])
    .where("companyId", "=", company.companyId)
    .execute();
  const journalOf = new Map(lines.map((row) => [row.id, row.journalId]));
  expect(journalOf.get(runs.before)).toBeNull();
  expect(journalOf.get(runs.soldAfter)).toBeNull();
  const depreciationJournalId = journalOf.get(runs.after);
  expect(
    await journalHeader(db, company.companyId, depreciationJournalId)
  ).toEqual({ sourceType: "Asset Depreciation", status: "Posted" });

  const disposal = await db
    .selectFrom("fixedAssetDisposal")
    .select("journalId")
    .where("fixedAssetId", "=", assets.scrapped)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(
    await journalHeader(db, company.companyId, disposal.journalId)
  ).toEqual({ sourceType: "Asset Disposal", status: "Posted" });

  const journals = await db
    .selectFrom("journal")
    .select(["id", "status", "sourceType", "postingDate", "description"])
    .where("companyId", "=", company.companyId)
    .where("id", "in", [depreciationJournalId!, disposal.journalId!])
    .orderBy("sourceType")
    .execute();
  expect(
    journals.map(({ id, postingDate, ...journal }) => ({
      ...journal,
      postingDate: String(postingDate)
    }))
  ).toEqual([
    {
      status: "Posted",
      sourceType: "Asset Depreciation",
      postingDate: endOfMonth(parseDate(company.cutoverDate)).toString(),
      description: "Depreciation: FA-ACTIVE"
    },
    {
      status: "Posted",
      sourceType: "Asset Disposal",
      postingDate: company.today,
      description: "Asset Disposal: FA-SCRAPPED (Scrapping)"
    }
  ]);
  const dimensions = await db
    .selectFrom("journalLineDimension as d")
    .innerJoin("journalLine as l", "l.id", "d.journalLineId")
    .select(["l.journalId", "d.valueId"])
    .where("l.journalId", "=", depreciationJournalId!)
    .execute();
  expect(dimensions.map((row) => row.valueId)).toEqual([classId, classId]);

  // The opening at the day before plus the runs after equals the register.
  expect(await glBalance(company, "accumulated-depreciation")).toBe(-300);
  expect(await assetAccumulated(company, assets.active)).toBe(300);
  expect(await glBalance(company, "fixed-assets")).toBe(1200);
  expect(await glBalance(company, "depreciation")).toBe(100);
  expect(await glBalance(company, "loss-on-disposal")).toBe(450);

  // Both journals stay out of provider sync; nothing else is recorded.
  const operations = await db
    .selectFrom("accountingSyncOperation")
    .select(["integration", "entityId", "status", "errorCode"])
    .where("companyId", "=", company.companyId)
    .execute();
  // Sorted here: the database collation orders ids by another rule.
  expect(operations.sort((a, b) => (a.entityId < b.entityId ? -1 : 1))).toEqual(
    [depreciationJournalId!, disposal.journalId!].sort().map((id) => ({
      integration: "xero",
      entityId: id,
      status: "Excluded",
      errorCode: "CUTOVER_REBUILT"
    }))
  );
});

test("enabling accounting writes a legacy recognition run again, and deferred revenue nets to the rows still to recognize", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await db
    .updateTable("accountDefault")
    .set({
      deferredRevenueAccount: company.account("deferred-revenue"),
      scrapAccount: company.account("scrap")
    })
    .where("companyId", "=", company.companyId)
    .execute();
  // Three months of service, the month before the cutover to the month
  // after it, invoiced before the cutover.
  const invoiceId = await postDeferredServiceInvoice(company);
  await moveBeforeCutover(company);
  const rows = await db
    .selectFrom("revenueRecognitionSchedule")
    .select(["id", "amount", sql<string>`"scheduledDate"::text`.as("date")])
    .where("companyId", "=", company.companyId)
    .where("type", "=", "Deferral")
    .orderBy("scheduledDate")
    .execute();
  expect(rows).toHaveLength(3);
  const [before, current, next] = rows as [
    (typeof rows)[number],
    (typeof rows)[number],
    (typeof rows)[number]
  ];
  expect(before.date < company.cutoverDate).toBe(true);
  expect(current.date >= company.cutoverDate).toBe(true);

  // A run posted the current month before the reset; the reset deleted
  // its journal.
  const runId = await postedRunWithoutJournal(company, current.id, {
    amount: Number(current.amount),
    periodEnd: current.date
  });

  const args = {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  };
  // Deferred the day before the cutover: the current and next months.
  const deferredOpening = round(Number(current.amount) + Number(next.amount));
  const deferred = (await getCutoverOpenItems(db, args)).filter(
    (item) => item.openItemType === "Deferred Revenue"
  );
  expect(deferred).toMatchObject([
    { documentId: invoiceId, amount: deferredOpening }
  ]);
  await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: company.account("receivables"), debit: 300, credit: 0 },
      {
        accountId: company.account("deferred-revenue"),
        debit: 0,
        credit: deferredOpening
      },
      {
        accountId: company.account("retained-earnings"),
        debit: 0,
        credit: round(300 - deferredOpening)
      }
    ]
  });
  expect((await getMigrationClearing(db, args)).total).toBe(0);

  // The wizard counts the runs before the enable journals them.
  const counted = await legacyDocumentCounts(company);
  const result = unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "activate-accounting",
      {
        ...args,
        confirmation: company.companyName
      },
      activateAccounting
    )
  );
  expect(journaledFamilies(result.legacyJournals)).toEqual(counted);
  expect(result.legacyJournals.revenueRecognitionRuns).toBe(1);

  const after = await db
    .selectFrom("revenueRecognitionSchedule")
    .select(["id", "status", "journalId"])
    .where("companyId", "=", company.companyId)
    .execute();
  const byId = new Map(after.map((row) => [row.id, row]));
  expect(byId.get(before.id)).toMatchObject({
    status: "Posted",
    journalId: null
  });
  expect(byId.get(next.id)).toMatchObject({
    status: "Planned",
    journalId: null
  });
  const journalId = byId.get(current.id)!.journalId;
  const run = await db
    .selectFrom("revenueRecognitionRun")
    .select("journalId")
    .where("id", "=", runId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(run.journalId).toBe(journalId);
  expect(
    await db
      .selectFrom("journal")
      .select(["status", "sourceType", "description"])
      .where("id", "=", journalId!)
      .where("companyId", "=", company.companyId)
      .executeTakeFirst()
  ).toEqual({
    status: "Posted",
    sourceType: "Revenue Recognition",
    description: "Revenue Recognition RR-LEGACY"
  });

  // Deferred revenue holds the next month only; the current month is
  // revenue after the cutover.
  expect(await glBalance(company, "deferred-revenue")).toBe(
    Number(next.amount)
  );
  expect(await glBalance(company, "sales")).toBe(Number(current.amount));
});

test("the opening net investment of a sales-type lease comes from its lease rows, not a commencement journal", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await db
    .updateTable("accountDefault")
    .set({ netInvestmentInLeasesAccount: company.account("fixed-assets") })
    .where("companyId", "=", company.companyId)
    .execute();
  const twoMonthsBefore = parseDate(company.cutoverDate)
    .subtract({ months: 2 })
    .toString();
  const { classId } = await legacyAssets(company, { runs: false });
  const agreementId = `${company.prefix}-ra`;
  await seedBatch({ db }, async (trx) => {
    // Commenced before the cutover, and one commenced after it.
    for (const [asset, disposalDate] of [
      ["leased-before", twoMonthsBefore],
      ["leased-after", company.today]
    ] as const) {
      await trx
        .insertInto("fixedAsset")
        .values({
          id: `${company.prefix}-${asset}`,
          fixedAssetId: asset.toUpperCase(),
          name: asset,
          fixedAssetClassId: classId,
          status: "Disposed",
          disposalMethod: "Sale",
          disposalDate,
          acquisitionCost: 1000,
          acquisitionDate: twoMonthsBefore,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    }
    await trx
      .insertInto("rentalAgreement")
      .values({
        id: agreementId,
        rentalAgreementId: "RA-1",
        customerId: company.customerId,
        locationId: company.locationId,
        currencyCode: "USD",
        exchangeRate: 1,
        discountRate: 6,
        startDate: twoMonthsBefore,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    for (const [line, asset] of [
      ["before", "leased-before"],
      ["after", "leased-after"]
    ] as const) {
      await trx
        .insertInto("rentalAgreementLine")
        .values({
          id: `${company.prefix}-line-${line}`,
          rentalAgreementId: agreementId,
          itemId: company.partId,
          fixedAssetId: `${company.prefix}-${asset}`,
          rate: 100,
          lessorClassification: "Sale",
          initialNetInvestment: 1000,
          status: "On Rent",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    }
    await trx
      .insertInto("rentalLeaseScheduleLine")
      .values(
        [
          [twoMonthsBefore, 1000, 950],
          [company.beforeCutover, 950, 900],
          [company.today, 900, 850]
        ].map(([periodDate, opening, closing]) => ({
          rentalAgreementLineId: `${company.prefix}-line-before`,
          periodDate: String(periodDate),
          openingNetInvestment: Number(opening),
          closingNetInvestment: Number(closing),
          paymentAmount: 60,
          interestAmount: 10,
          principalAmount: 50,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });

  const items = await getCutoverOpenItems(db, {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  });
  expect(
    items.filter((item) => item.openItemType === "Lease Net Investment")
  ).toMatchObject([
    {
      accountId: company.account("fixed-assets"),
      documentType: "Rental Agreement",
      documentId: agreementId,
      amount: 900
    }
  ]);
});

test("an asset bought before the cutover and sold after the reset keeps its opening, and its sale journal clears it", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  const { classId } = await legacyAssets(company, { runs: false });
  const acquired = parseDate(company.cutoverDate)
    .subtract({ years: 1 })
    .toString();
  const monthEnd = endOfMonth(parseDate(company.cutoverDate)).toString();
  const assets = {
    invoiced: `${company.prefix}-invoiced`,
    shipped: `${company.prefix}-shipped`
  };
  // Each asset: cost 400, accumulated 120, of it 20 by a Posted run after
  // the cutover whose journal the reset deleted.
  await seedBatch({ db }, async (trx) => {
    await trx
      .insertInto("fixedAsset")
      .values(
        Object.entries(assets).map(([name, id]) => ({
          id,
          fixedAssetId: `FA-${name.toUpperCase()}`,
          name,
          fixedAssetClassId: classId,
          status: "Active" as const,
          acquisitionCost: 400,
          acquisitionDate: acquired,
          depreciationStartDate: acquired,
          accumulatedDepreciation: 120,
          locationId: company.locationId,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
    await trx
      .insertInto("depreciationRun")
      .values({
        id: `${company.prefix}-dep-after`,
        depreciationRunId: "DEP-AFTER",
        periodEnd: monthEnd,
        status: "Posted",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("depreciationRunLine")
      .values(
        Object.values(assets).map((fixedAssetId) => ({
          depreciationRunId: `${company.prefix}-dep-after`,
          fixedAssetId,
          periodEnd: monthEnd,
          amount: 20,
          companyId: company.companyId
        }))
      )
      .execute();
  });

  // Sold after the reset, so each sale writes a Provisional journal and
  // leaves `fixedAssetDisposal.journalId` empty.
  await sellAssetOnInvoice(company, assets.invoiced);
  await shipAsset(company, assets.shipped);
  const disposals = await db
    .selectFrom("fixedAssetDisposal")
    .select(["fixedAssetId", "journalId"])
    .where("companyId", "=", company.companyId)
    .orderBy("fixedAssetId")
    .execute();
  expect(disposals).toEqual(
    Object.values(assets)
      .sort()
      .map((fixedAssetId) => ({ fixedAssetId, journalId: null }))
  );

  const args = {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  };
  expect(
    (await getCutoverFixedAssets(db, args)).map((asset) => ({
      id: asset.id,
      cost: asset.cost,
      accumulatedDepreciation: asset.accumulatedDepreciation
    }))
  ).toEqual(
    [assets.invoiced, assets.shipped].map((id) => ({
      id,
      cost: 400,
      accumulatedDepreciation: 100
    }))
  );
  await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: company.account("fixed-assets"), debit: 800, credit: 0 },
      {
        accountId: company.account("accumulated-depreciation"),
        debit: 0,
        credit: 200
      },
      {
        accountId: company.account("retained-earnings"),
        debit: 0,
        credit: 600
      }
    ]
  });
  expect((await getMigrationClearing(db, args)).total).toBe(0);

  // The wizard counts the runs before the enable journals them.
  const counted = await legacyDocumentCounts(company);
  const result = unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "activate-accounting",
      {
        ...args,
        confirmation: company.companyName
      },
      activateAccounting
    )
  );
  expect(journaledFamilies(result.legacyJournals)).toEqual(counted);
  expect(result.legacyJournals.depreciationRuns).toBe(1);

  // Opening, the rebuilt run and the sale: both accounts net to 0.
  expect(await glBalance(company, "fixed-assets")).toBe(0);
  expect(await glBalance(company, "accumulated-depreciation")).toBe(0);
  expect(await glBalance(company, "migration-clearing")).toBe(0);
});

/** Sells the asset for 300 on a direct sales invoice, posted today. */
async function sellAssetOnInvoice(company: UnbookedCompany, assetId: string) {
  const invoiceId = `${company.prefix}-asset-invoice`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("salesInvoice")
      .values({
        id: invoiceId,
        invoiceId: "INV-ASSET",
        customerId: company.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        postingDate: company.today,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceShipment")
      .values({
        id: invoiceId,
        shippingCost: 0,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceLine")
      .values({
        invoiceId,
        invoiceLineType: "Fixed Asset",
        assetId,
        quantity: 1,
        unitPrice: 300,
        exchangeRate: 1,
        unitOfMeasureCode: "EA",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-sales-invoice",
      { type: "post", invoiceId },
      postSalesInvoice
    )
  );
}

/** Ships the asset on a sales order, today. */
async function shipAsset(company: UnbookedCompany, assetId: string) {
  const salesOrderId = `${company.prefix}-asset-so`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("salesOrder")
      .values({
        id: salesOrderId,
        salesOrderId: "SO-ASSET",
        customerId: company.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesOrderShipment")
      .values({ id: salesOrderId, companyId: company.companyId })
      .execute();
    await trx
      .insertInto("salesOrderLine")
      .values({
        salesOrderId,
        salesOrderLineType: "Fixed Asset",
        assetId,
        saleQuantity: 1,
        unitPrice: 300,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  const shipment = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "shipmentFromSalesOrder",
      salesOrderId,
      locationId: company.locationId
    })
  );
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-shipment",
      { type: "post", shipmentId: shipment.id },
      postShipment
    )
  );
}

async function assetAccumulated(company: UnbookedCompany, id: string) {
  const row = await company.db
    .selectFrom("fixedAsset")
    .select("accumulatedDepreciation")
    .where("id", "=", id)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  return Number(row.accumulatedDepreciation);
}

/**
 * A fixed asset class and three assets bought before the cutover, as the
 * reset left them: an Active asset with a run before the cutover and one
 * after it (accumulated 300, 100 of it after), an asset scrapped after the
 * cutover (accumulated 150), and an asset sold after the cutover before the
 * reset (no journal; a run of 20 after the cutover). No run has a journal.
 */
async function legacyAssets(company: UnbookedCompany, { runs = true } = {}) {
  await company.db
    .updateTable("accountDefault")
    .set({ scrapAccount: company.account("scrap") })
    .where("companyId", "=", company.companyId)
    .execute();
  const classId = `${company.prefix}-class`;
  const assets = {
    active: `${company.prefix}-active`,
    scrapped: `${company.prefix}-scrapped`,
    sold: `${company.prefix}-sold`
  };
  const lineIds = {
    before: `${company.prefix}-run-before`,
    after: `${company.prefix}-run-after`,
    soldAfter: `${company.prefix}-run-sold-after`
  };
  const acquired = parseDate(company.cutoverDate)
    .subtract({ years: 1 })
    .toString();
  const monthEnd = endOfMonth(parseDate(company.cutoverDate)).toString();
  await seed(company, async (trx) => {
    await trx
      .insertInto("dimension")
      .values({
        name: "Asset Class",
        entityType: "FixedAssetClass",
        companyGroupId: company.groupId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("fixedAssetClass")
      .values({
        id: classId,
        name: "Machinery",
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
    if (!runs) return;
    const asset = (
      id: string,
      readableId: string,
      cost: number,
      accumulated: number,
      disposal?: "Scrapping" | "Sale"
    ) => ({
      id,
      fixedAssetId: readableId,
      name: readableId,
      fixedAssetClassId: classId,
      status: disposal ? ("Disposed" as const) : ("Active" as const),
      ...(disposal
        ? { disposalMethod: disposal, disposalDate: company.today }
        : {}),
      acquisitionCost: cost,
      acquisitionDate: acquired,
      depreciationStartDate: acquired,
      accumulatedDepreciation: accumulated,
      companyId: company.companyId,
      createdBy: USER
    });
    await trx
      .insertInto("fixedAsset")
      .values([
        asset(assets.active, "FA-ACTIVE", 1200, 300),
        asset(assets.scrapped, "FA-SCRAPPED", 600, 150, "Scrapping"),
        asset(assets.sold, "FA-SOLD", 400, 120, "Sale")
      ])
      .execute();
    await trx
      .insertInto("fixedAssetDisposal")
      .values(
        (
          [
            [assets.scrapped, "Scrapping", 450],
            [assets.sold, "Sale", 280]
          ] as const
        ).map(([fixedAssetId, disposalMethod, nbv]) => ({
          fixedAssetId,
          disposalMethod,
          disposalDate: company.today,
          saleProceeds: 0,
          netBookValueAtDisposal: nbv,
          gainLoss: -nbv,
          companyId: company.companyId,
          createdBy: USER
        }))
      )
      .execute();
    await trx
      .insertInto("depreciationRun")
      .values([
        {
          id: `${company.prefix}-dep-before`,
          depreciationRunId: "DEP-BEFORE",
          periodEnd: company.beforeCutover,
          status: "Posted",
          companyId: company.companyId,
          createdBy: USER
        },
        {
          id: `${company.prefix}-dep-after`,
          depreciationRunId: "DEP-AFTER",
          periodEnd: monthEnd,
          status: "Posted",
          companyId: company.companyId,
          createdBy: USER
        }
      ])
      .execute();
    await trx
      .insertInto("depreciationRunLine")
      .values([
        {
          id: lineIds.before,
          depreciationRunId: `${company.prefix}-dep-before`,
          fixedAssetId: assets.active,
          periodEnd: company.beforeCutover,
          amount: 100,
          companyId: company.companyId
        },
        {
          id: lineIds.after,
          depreciationRunId: `${company.prefix}-dep-after`,
          fixedAssetId: assets.active,
          periodEnd: monthEnd,
          amount: 100,
          companyId: company.companyId
        },
        {
          id: lineIds.soldAfter,
          depreciationRunId: `${company.prefix}-dep-after`,
          fixedAssetId: assets.sold,
          periodEnd: monthEnd,
          amount: 20,
          companyId: company.companyId
        }
      ])
      .execute();
  });
  return { classId, assets, runs: lineIds };
}

/** A sales invoice of 300 for three months of service, the month before the
 *  cutover to the month after it. */
async function postDeferredServiceInvoice(
  company: UnbookedCompany
): Promise<string> {
  const invoiceId = `${company.prefix}-deferred-invoice`;
  const cutover = parseDate(company.cutoverDate);
  await seed(company, async (trx) => {
    await trx
      .insertInto("salesInvoice")
      .values({
        id: invoiceId,
        invoiceId: "INV-DEFERRED",
        customerId: company.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        postingDate: company.today,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceShipment")
      .values({
        id: invoiceId,
        shippingCost: 0,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceLine")
      .values({
        invoiceId,
        invoiceLineType: "Service",
        itemId: company.serviceId,
        quantity: 1,
        unitPrice: 300,
        exchangeRate: 1,
        unitOfMeasureCode: "EA",
        serviceStartDate: cutover.subtract({ months: 1 }).toString(),
        serviceEndDate: endOfMonth(cutover.add({ months: 1 })).toString(),
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-sales-invoice",
      { type: "post", invoiceId },
      postSalesInvoice
    )
  );
  return invoiceId;
}

/** A Posted recognition run holding one schedule row, with no journal. */
async function postedRunWithoutJournal(
  company: UnbookedCompany,
  scheduleId: string,
  { amount, periodEnd }: { amount: number; periodEnd: string }
): Promise<string> {
  const runId = `${company.prefix}-rr`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("revenueRecognitionRun")
      .values({
        id: runId,
        runId: "RR-LEGACY",
        periodEnd: endOfMonth(parseDate(periodEnd)).toString(),
        status: "Posted",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    const runLine = await trx
      .insertInto("revenueRecognitionRunLine")
      .values({
        runId,
        scheduleId,
        amount,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .updateTable("revenueRecognitionSchedule")
      .set({ status: "Posted", runLineId: runLine.id })
      .where("id", "=", scheduleId)
      .where("companyId", "=", company.companyId)
      .execute();
  });
  return runId;
}

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database (SUPABASE_DB_URL); skipped without one.
// A nonconformance scrap, an inventory count, a stock correction and a stock
// quantity CSV import, before and after the
// company's accounting cutover: Provisional with no period before it, Posted
// in the period of the posting date after it.

import type { Database } from "@carbon/database";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  postInventoryCount,
  postStockMovementCorrection
} from "~/modules/inventory/inventory.service";
import { postNonconformance } from "~/modules/quality/quality.service";
import {
  importStockQuantities,
  invokePosting
} from "~/modules/shared/shared.service";
import {
  expectPostedJournals,
  expectProvisionalJournals,
  type Company,
  journalLinesOf,
  newJournals,
  seed,
  stampCutover,
  USER,
  unwrap
} from "./fixtures/company";
import { stockPart } from "./fixtures/documents";
import { expect, test } from "./test";

/** A nonconformance at the fixture's location. */
async function nonConformance(company: Company, key: string): Promise<string> {
  const id = `${company.prefix}-ncr-${key}`;
  await seed(company, async (trx) => {
    const type = await trx
      .insertInto("nonConformanceType")
      .values({
        name: `${company.prefix} damage ${key}`,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("nonConformance")
      .values({
        id,
        nonConformanceId: `NCR-${key}`,
        name: "Damaged brackets",
        source: "Internal",
        locationId: company.locationId,
        nonConformanceTypeId: type.id,
        openDate: company.today,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return id;
}

/** Scraps two parts on the nonconformance. */
async function scrapOnNonConformance(company: Company, documentId: string) {
  return newJournals(company, async () =>
    unwrap(
      await invokePosting(
        company.service,
        "post-nonconformance",
        {
          documentType: "Non-Conformance",
          documentId,
          movements: [
            {
              itemId: company.partId,
              locationId: company.locationId,
              quantity: -2
            }
          ]
        },
        postNonconformance
      )
    )
  );
}

/** A Pending count of the part with a snapshot of 0 and 3 counted. */
async function pendingCount(company: Company, key: string): Promise<string> {
  const id = `${company.prefix}-count-${key}`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("inventoryCount")
      .values({
        id,
        inventoryCountId: `IC-${key}`,
        locationId: company.locationId,
        status: "Pending",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("inventoryCountLine")
      .values({
        inventoryCountId: id,
        itemId: company.partId,
        locationId: company.locationId,
        systemQuantity: 0,
        countedQuantity: 3,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  return id;
}

test("a nonconformance scrap writes a Provisional journal before the cutover and a Posted one after it", async ({
  company
}) => {
  await stockPart(company, 10);

  const before = await nonConformance(company, "1");
  const provisional = await scrapOnNonConformance(company, before);
  await expectProvisionalJournals(company, provisional, "Non-Conformance");
  expect(await journalLinesOf(company, provisional)).toEqual([
    {
      accountId: company.account("inventory"),
      amount: -20,
      accountDefaultRole: null,
      documentType: "Non-Conformance"
    },
    {
      accountId: company.account("scrap"),
      amount: 20,
      accountDefaultRole: null,
      documentType: "Non-Conformance"
    }
  ]);

  const periodId = await stampCutover(company);
  const after = await nonConformance(company, "2");
  const posted = await scrapOnNonConformance(company, after);
  await expectPostedJournals(company, posted, "Non-Conformance", periodId);
});

test("a nonconformance scrap with no scrap account default posts to the variance account before the cutover", async ({
  company,
  db
}) => {
  await db
    .updateTable("accountDefault")
    .set({ scrapAccount: null })
    .where("companyId", "=", company.companyId)
    .execute();
  await stockPart(company, 10);

  const journals = await scrapOnNonConformance(
    company,
    await nonConformance(company, "1")
  );
  await expectProvisionalJournals(company, journals, "Non-Conformance");
  expect(await journalLinesOf(company, journals)).toEqual([
    {
      accountId: company.account("adjustment-variance"),
      amount: 20,
      accountDefaultRole: null,
      documentType: "Non-Conformance"
    },
    {
      accountId: company.account("inventory"),
      amount: -20,
      accountDefaultRole: null,
      documentType: "Non-Conformance"
    }
  ]);
});

test("an inventory count writes a Provisional journal before the cutover and a Posted one after it", async ({
  company
}) => {
  const before = await pendingCount(company, "1");
  const provisional = await newJournals(company, async () =>
    unwrap(
      await invokePosting(
        company.service,
        "post-inventory-count",
        { inventoryCountId: before },
        postInventoryCount
      )
    )
  );
  await expectProvisionalJournals(company, provisional, "Inventory Adjustment");

  const periodId = await stampCutover(company);
  const after = await pendingCount(company, "2");
  const posted = await newJournals(company, async () =>
    unwrap(
      await invokePosting(
        company.service,
        "post-inventory-count",
        { inventoryCountId: after },
        postInventoryCount
      )
    )
  );
  await expectPostedJournals(company, posted, "Inventory Adjustment", periodId);
});

/** The latest positive adjustment of the part. */
async function latestPositiveAdjustment(company: Company): Promise<string> {
  const row = await company.db
    .selectFrom("itemLedger")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("itemId", "=", company.partId)
    .where("entryType", "=", "Positive Adjmt.")
    .where("correctionOfItemLedgerId", "is", null)
    .orderBy("entryNumber", "desc")
    .executeTakeFirstOrThrow();
  return row.id;
}

/** Imports 3 of the part as opening stock. */
async function importThree(company: Company) {
  const summary = {
    inserted: 0,
    updated: 0,
    errors: [] as { row: number; reason: string }[],
    skipped: [] as { row: number; reason: string }[]
  };
  await importStockQuantities(
    company.db,
    // The stock importer never reads its Supabase client.
    undefined as unknown as SupabaseClient<Database>,
    {
      table: "inventoryQuantity",
      mappedRecords: [
        {
          readableId: `${company.prefix}-PART`,
          locationId: company.locationId,
          quantity: "3"
        }
      ],
      companyId: company.companyId,
      userId: USER,
      summary
    }
  );
  expect(summary.errors).toEqual([]);
  expect(summary.skipped).toEqual([]);
}

test("a stock movement correction writes a Provisional journal before the cutover and a Posted one after it", async ({
  company
}) => {
  // A positive adjustment of 5 that should have been 6.
  await stockPart(company, 5);
  const before = await latestPositiveAdjustment(company);
  const provisional = await newJournals(company, async () =>
    unwrap(
      await invokePosting(
        company.service,
        "correct-stock-movement",
        { itemLedgerId: before, correctedQuantity: 6 },
        postStockMovementCorrection
      )
    )
  );
  await expectProvisionalJournals(company, provisional, "Inventory Adjustment");

  const periodId = await stampCutover(company);
  await stockPart(company, 5);
  const after = await latestPositiveAdjustment(company);
  expect(after).not.toBe(before);
  const posted = await newJournals(company, async () =>
    unwrap(
      await invokePosting(
        company.service,
        "correct-stock-movement",
        { itemLedgerId: after, correctedQuantity: 6 },
        postStockMovementCorrection
      )
    )
  );
  await expectPostedJournals(company, posted, "Inventory Adjustment", periodId);
});

test("a stock quantity CSV import writes a Provisional journal before the cutover and a Posted one after it", async ({
  company
}) => {
  const provisional = await newJournals(company, () => importThree(company));
  await expectProvisionalJournals(company, provisional, "Inventory Adjustment");

  const periodId = await stampCutover(company);
  const posted = await newJournals(company, () => importThree(company));
  await expectPostedJournals(company, posted, "Inventory Adjustment", periodId);
});

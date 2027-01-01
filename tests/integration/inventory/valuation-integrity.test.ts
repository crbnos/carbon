// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  getCutoverInventoryValuation,
  saveOpeningTrialBalance,
  setCutoverItemCost
} from "@carbon/database/accounting-cutover-reads";
import { round } from "@carbon/database/precision";
import { datetime } from "@carbon/utils/datetime";
import { parseDate } from "@internationalized/date";
import {
  createUnbookedCompany,
  glBalance,
  moveBeforeCutover,
  openLayersValue,
  receiveFiveParts,
  shipFiveParts,
  type UnbookedCompany
} from "@tests/helpers/accounting-activation";
import {
  type Company,
  locationOf,
  seedBatch,
  stampCutover,
  unwrap,
  USER
} from "@tests/helpers/company";
import { type Db, withoutTriggers } from "@tests/helpers/database";
import { handlesOf, systemServiceOf } from "@tests/helpers/handles";
import {
  outsideProcessingOrder,
  receive
} from "@tests/helpers/outside-processing";
import {
  deadlocked,
  race,
  raceRounds,
  raceTimeout,
  succeeded,
  unexpectedRefusals
} from "@tests/helpers/race";
import {
  backendPid,
  pausingAfterSelect,
  waitUntilBlocked
} from "@tests/helpers/row-lock-race";
import {
  getTestServiceRoleClient,
  operationContext
} from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { enableAccountingCutover } from "~/modules/accounting/accounting.server";
import { activateAccounting } from "~/modules/accounting/accounting.service";
import {
  createInventoryReconciliationJournal as createInventoryReconciliationJournalOp,
  getInventoryReconciliationDraft as getInventoryReconciliationDraftOp,
  getInventoryReconciliationEligibility as getInventoryReconciliationEligibilityOp,
  importOpeningLayers,
  postReceipt as postReceiptOperation,
  updateReceiptLines
} from "~/modules/inventory/inventory.server";
import {
  assertReconciliationAllowed,
  createInventoryReconciliationJournal,
  findInventoryReconciliationDraft,
  getInventoryReconciliationEligibility,
  getInventoryValuation,
  getInventoryValuationTieOut,
  inventoryReconciliationDescription,
  postReceipt,
  postShipment
} from "~/modules/inventory/inventory.service";
import { postPurchaseInvoice } from "~/modules/invoicing/invoicing.service";
import {
  closeJob as closeJobOp,
  completeJob as completeJobOp
} from "~/modules/production/production.server";
import { importOpeningPurchaseReceipts } from "~/modules/purchasing/purchasing.server";
import {
  buildCostLedgerRow,
  buildItemLedgerRow,
  getAccountingPeriodForDate,
  invokeCreate,
  invokePosting
} from "~/modules/shared/shared.service";

async function journalSequenceNext(db: Db, companyId: string): Promise<number> {
  const row = await db
    .selectFrom("sequence")
    .select("next")
    .where("table", "=", "journalEntry")
    .where("companyId", "=", companyId)
    .executeTakeFirstOrThrow();
  return Number(row.next);
}

async function draftReconciliationJournals(
  db: Db,
  companyId: string,
  asOfDate?: string
) {
  let query = db
    .selectFrom("journal")
    .select(["id", "journalEntryId", "postingDate", "status", "description"])
    .where("companyId", "=", companyId)
    .where("status", "=", "Draft")
    .where("sourceType", "=", "Manual");
  if (asOfDate) {
    query = query
      .where("postingDate", "=", asOfDate)
      .where("description", "=", inventoryReconciliationDescription(asOfDate));
  }
  return query.orderBy("createdAt").execute();
}

async function moveLedgerAndReceiptsToDate(
  db: Db,
  companyId: string,
  date: string
) {
  await seedBatch({ db }, async (trx) => {
    for (const table of [
      "journal",
      "itemLedger",
      "costLedger",
      "receipt"
    ] as const) {
      await trx
        .updateTable(table)
        .set({ postingDate: date })
        .where("companyId", "=", companyId)
        .execute();
    }
  });
}

/** Sets up an activated company with a verified current-day inventory variance
 *  of +15 (subledger 50 vs GL 35) and clean cost layers. */
async function setupVerifiedCurrentDayVariance(db: Db) {
  const f = await createUnbookedCompany(db);
  await db
    .updateTable("accountDefault")
    .set({ scrapAccount: f.account("scrap") })
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  const enabled = await invokePosting(
    handlesOf(f.ctx),
    "activate-accounting",
    {
      companyId: f.companyId,
      cutoverDate: f.cutoverDate,
      confirmation: f.companyName
    },
    activateAccounting
  );
  expect(enabled.error).toBeFalsy();

  // Receive 5 units @ $10 on company today (subledger = 50, GL = 50).
  await receiveFiveParts(f, { id: "stock", unitPrice: 10 });
  expect(await glBalance(f, "inventory")).toBe(50);

  // Create a genuine current-day GL-vs-subledger discrepancy of +15 via a
  // Posted manual journal crediting Inventory and debiting filler/expense.
  const period = await db
    .selectFrom("accountingPeriod")
    .select("id")
    .where("companyId", "=", f.companyId)
    .where("status", "=", "Active")
    .executeTakeFirstOrThrow();

  await seedBatch(f, async (trx) => {
    const manual = await trx
      .insertInto("journal")
      .values({
        companyId: f.companyId,
        journalEntryId: `${f.prefix}-ADJ-1`,
        description: "Manual GL reclassification creating current-day variance",
        postingDate: f.today,
        sourceType: "Manual",
        status: "Posted",
        accountingPeriodId: period.id,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const ref = `${f.prefix}-ref-1`;
    await trx
      .insertInto("journalLine")
      .values([
        {
          companyId: f.companyId,
          journalId: manual.id,
          accountId: f.account("inventory"),
          description: "Manual GL reduction",
          amount: -15,
          journalLineReference: ref
        },
        {
          companyId: f.companyId,
          journalId: manual.id,
          accountId: f.account("scrap"),
          description: "Offsetting manual adjustment",
          amount: 15,
          journalLineReference: ref
        }
      ])
      .execute();
  });

  expect(await glBalance(f, "inventory")).toBe(35);
  return f;
}

async function setStandardCost(f: Company, standardCost: number) {
  await seedBatch(f, (trx) =>
    trx
      .updateTable("itemCost")
      .set({ costingMethod: "Standard", standardCost })
      .where("companyId", "=", f.companyId)
      .where("itemId", "=", f.assemblyId)
      .execute()
  );
}

async function postStandardCostJob(f: Company, unitPrice: number) {
  await setStandardCost(f, 10);
  const order = await outsideProcessingOrder(f, {
    thenInHouse: true,
    unitPrice
  });
  await receive(f, order.purchaseOrderId, 10);
  const completed = (
    await completeJobOp(operationContext(f, getTestServiceRoleClient(), USER), {
      jobId: order.jobId,
      quantityComplete: 10,
      locationId: f.locationId
    })
  ).unwrap();
  expect(completed.warning).toBeFalsy();
  const closed = (
    await closeJobOp(operationContext(f, getTestServiceRoleClient(), USER), {
      jobId: order.jobId
    })
  ).unwrap();
  expect(closed.warning).toBeFalsy();
  return order;
}

test("M3 historical FIFO valuation stays exact ($50) before and after stock replacement, with zero tie-out variance, no spurious draft, and pre-cutover refusal", async ({
  db,
  client
}) => {
  const f = await createUnbookedCompany(db);
  const companyToday = parseDate(f.today);
  // First day of a period strictly before company today (even on day 1 of a month).
  const historicalCutover =
    companyToday.day > 1
      ? companyToday.set({ day: 1 })
      : companyToday.subtract({ months: 1 }).set({ day: 1 });
  const historicalDate = historicalCutover.toString();
  const openingStockDate = historicalCutover.subtract({ days: 1 }).toString();

  await receiveFiveParts(f, { id: "prior", unitPrice: 10 });
  await moveLedgerAndReceiptsToDate(db, f.companyId, openingStockDate);

  await db
    .updateTable("accountDefault")
    .set({ scrapAccount: f.account("scrap") })
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();

  await saveOpeningTrialBalance(db, {
    companyId: f.companyId,
    cutoverDate: historicalDate,
    userId: USER,
    lines: [
      { accountId: f.account("inventory"), debit: 50, credit: 0 },
      { accountId: f.account("grni"), debit: 0, credit: 50 }
    ]
  });

  const enabled = await invokePosting(
    handlesOf(f.ctx),
    "activate-accounting",
    {
      companyId: f.companyId,
      cutoverDate: historicalDate,
      confirmation: f.companyName
    },
    activateAccounting
  );
  expect(enabled.error).toBeFalsy();
  expect(await glBalance(f, "inventory")).toBe(50);

  // Confirm historical valuation and tie-out before stock replacement.
  const priorVal = await getInventoryValuation(client, f.companyId, {
    asOfDate: historicalDate
  });
  expect(priorVal.error).toBeNull();
  expect(Number(priorVal.data?.[0]?.quantityOnHand ?? 0)).toBe(5);
  expect(Number(priorVal.data?.[0]?.unitCost ?? 0)).toBe(10);
  expect(Number(priorVal.data?.[0]?.totalValue ?? 0)).toBe(50);

  const priorPreCutoverVal = await getInventoryValuation(client, f.companyId, {
    asOfDate: openingStockDate
  });
  expect(priorPreCutoverVal.error).toBeNull();
  expect(Number(priorPreCutoverVal.data?.[0]?.totalValue ?? 0)).toBe(50);

  const priorTieOut = await getInventoryValuationTieOut(
    client,
    f.companyId,
    historicalDate
  );
  expect(priorTieOut.error).toBeNull();
  const priorInventoryRow = priorTieOut.data?.find(
    (row) => row.accountId === f.account("inventory")
  );
  expect(Number(priorInventoryRow?.subledgerValue ?? 0)).toBe(50);
  expect(Number(priorInventoryRow?.glBalance ?? 0)).toBe(50);
  expect(Number(priorInventoryRow?.variance ?? 0)).toBe(0);

  // Today, sell the 5 opening units (@ $10) and replace them with 5 units @ $20.
  await shipFiveParts(f);
  await receiveFiveParts(f, { id: "replacement", unitPrice: 20 });
  expect(await glBalance(f, "inventory")).toBe(100);

  // Current valuation reflects the $20 replacement stock ($100).
  const currentVal = await getInventoryValuation(client, f.companyId, {});
  expect(currentVal.error).toBeNull();
  expect(Number(currentVal.data?.[0]?.totalValue ?? 0)).toBe(100);

  // Historical valuation as of both cutoverDate and beforeCutover MUST stay $50!
  const afterVal = await getInventoryValuation(client, f.companyId, {
    asOfDate: historicalDate
  });
  expect(afterVal.error).toBeNull();
  expect(Number(afterVal.data?.[0]?.quantityOnHand ?? 0)).toBe(5);
  expect(Number(afterVal.data?.[0]?.unitCost ?? 0)).toBe(10);
  expect(Number(afterVal.data?.[0]?.totalValue ?? 0)).toBe(50);

  const afterPreCutoverVal = await getInventoryValuation(client, f.companyId, {
    asOfDate: openingStockDate
  });
  expect(afterPreCutoverVal.error).toBeNull();
  expect(Number(afterPreCutoverVal.data?.[0]?.totalValue ?? 0)).toBe(50);

  // Historical tie-out variance MUST remain $0 (no phantom +$50 variance!).
  const afterTieOut = await getInventoryValuationTieOut(
    client,
    f.companyId,
    historicalDate
  );
  expect(afterTieOut.error).toBeNull();
  const afterInventoryRow = afterTieOut.data?.find(
    (row) => row.accountId === f.account("inventory")
  );
  expect(Number(afterInventoryRow?.subledgerValue ?? 0)).toBe(50);
  expect(Number(afterInventoryRow?.glBalance ?? 0)).toBe(50);
  expect(Number(afterInventoryRow?.variance ?? 0)).toBe(0);

  // Post-cutover date with verified dated cost history is eligible; zero
  // variance means NO draft is created and NO sequence is consumed.
  const postCutoverEligibility = await getInventoryReconciliationEligibility(
    db,
    f.companyId,
    historicalDate
  );
  expect(postCutoverEligibility).toEqual({
    allowed: true,
    companyToday: f.today
  });

  const seqBefore = await journalSequenceNext(db, f.companyId);

  const zeroVarianceService = await createInventoryReconciliationJournal(
    client,
    db,
    f.companyId,
    { asOfDate: historicalDate, userId: USER }
  );
  expect(zeroVarianceService.data).toBeNull();
  expect(zeroVarianceService.error?.message).toMatch(/variance is zero/i);

  const ctx = operationContext(
    { companyId: f.companyId, groupId: f.groupId, db },
    client,
    USER
  );
  const zeroVarianceOp = await createInventoryReconciliationJournalOp(ctx, {
    asOfDate: historicalDate
  });
  expect(zeroVarianceOp.isErr()).toBe(true);

  // Pre-cutover dates (< accountingCutoverDate) remain strictly refused before
  // sequence allocation.
  const preCutoverEligibility = await getInventoryReconciliationEligibility(
    db,
    f.companyId,
    openingStockDate
  );
  expect(preCutoverEligibility).toMatchObject({
    allowed: false,
    code: "HISTORICAL_VALUATION_UNVERIFIED",
    companyToday: f.today
  });

  const preCutoverService = await createInventoryReconciliationJournal(
    client,
    db,
    f.companyId,
    { asOfDate: openingStockDate, userId: USER }
  );
  expect(preCutoverService.data).toBeNull();
  expect(preCutoverService.error?.message).toContain(openingStockDate);
  expect(preCutoverService.error?.message).toContain(historicalDate);

  const preCutoverOp = await createInventoryReconciliationJournalOp(ctx, {
    asOfDate: openingStockDate
  });
  expect(preCutoverOp.isErr()).toBe(true);

  // Zero draft journals created and sequence counter completely unchanged.
  expect(await draftReconciliationJournals(db, f.companyId)).toHaveLength(0);
  expect(await journalSequenceNext(db, f.companyId)).toBe(seqBefore);

  // When a genuine dated GL discrepancy DOES exist on a verified post-cutover
  // historical date, reconciliation creates one balanced Draft journal dated
  // that historical date and blocks duplicate submissions.
  // On the first of the month, neither the opening balance nor today's
  // replacement posts in the cutover month. This adjustment opens its period.
  const historicalPeriodId = await getAccountingPeriodForDate(
    f.companyId,
    db,
    historicalDate
  );
  await seedBatch(f, async (trx) => {
    const manual = await trx
      .insertInto("journal")
      .values({
        companyId: f.companyId,
        journalEntryId: `${f.prefix}-HIST-ADJ`,
        description: "Historical GL reclassification creating +$15 variance",
        postingDate: historicalDate,
        sourceType: "Manual",
        status: "Posted",
        accountingPeriodId: historicalPeriodId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const ref = `${f.prefix}-hist-ref`;
    await trx
      .insertInto("journalLine")
      .values([
        {
          companyId: f.companyId,
          journalId: manual.id,
          accountId: f.account("inventory"),
          description: "Historical GL credit",
          amount: -15,
          journalLineReference: ref
        },
        {
          companyId: f.companyId,
          journalId: manual.id,
          accountId: f.account("scrap"),
          description: "Offset",
          amount: 15,
          journalLineReference: ref
        }
      ])
      .execute();
  });

  const discrepantTieOut = await getInventoryValuationTieOut(
    client,
    f.companyId,
    historicalDate
  );
  expect(discrepantTieOut.error).toBeNull();
  expect(
    Number(
      discrepantTieOut.data?.find(
        (row) => row.accountId === f.account("inventory")
      )?.variance ?? 0
    )
  ).toBe(15);

  const created = (
    await createInventoryReconciliationJournalOp(ctx, {
      asOfDate: historicalDate
    })
  ).unwrap();
  expect(await journalSequenceNext(db, f.companyId)).toBe(seqBefore + 1);
  const drafts = await draftReconciliationJournals(
    db,
    f.companyId,
    historicalDate
  );
  expect(drafts).toHaveLength(1);
  expect(drafts[0]).toMatchObject({
    id: created.journalId,
    postingDate: historicalDate,
    status: "Draft"
  });
});

test("invalid and future reconciliation dates are refused before sequence allocation", async ({
  company: f,
  db,
  client
}) => {
  await stampCutover(f);
  const seqBefore = await journalSequenceNext(db, f.companyId);
  const tomorrow = parseDate(f.today).add({ days: 1 }).toString();

  for (const invalidDate of [
    "",
    "not-a-date",
    "2026-02-30",
    "2026-13-01",
    "2026-1-5",
    `${f.today}T00:00:00Z`
  ]) {
    const eligibility = await getInventoryReconciliationEligibility(
      db,
      f.companyId,
      invalidDate
    );
    expect(eligibility).toMatchObject({
      allowed: false,
      code: "INVALID_AS_OF_DATE",
      companyToday: f.today
    });
    await expect(
      assertReconciliationAllowed(db, f.companyId, invalidDate)
    ).rejects.toThrow(/Invalid reconciliation date/i);

    const response = await createInventoryReconciliationJournal(
      client,
      db,
      f.companyId,
      { asOfDate: invalidDate, userId: USER }
    );
    expect(response.data).toBeNull();
    expect(response.error?.message).toMatch(/Invalid reconciliation date/i);
  }

  const futureEligibility = await getInventoryReconciliationEligibility(
    db,
    f.companyId,
    tomorrow
  );
  expect(futureEligibility).toMatchObject({
    allowed: false,
    code: "FUTURE_AS_OF_DATE",
    companyToday: f.today
  });
  await expect(
    assertReconciliationAllowed(db, f.companyId, tomorrow)
  ).rejects.toThrow(/future/i);

  const futureResponse = await createInventoryReconciliationJournal(
    client,
    db,
    f.companyId,
    { asOfDate: tomorrow, userId: USER }
  );
  expect(futureResponse.data).toBeNull();
  expect(futureResponse.error?.message).toMatch(/future/i);

  expect(await draftReconciliationJournals(db, f.companyId)).toHaveLength(0);
  expect(await journalSequenceNext(db, f.companyId)).toBe(seqBefore);
});

test("reconciliation date eligibility resolves today in each company's own timezone", async ({
  company,
  otherCompany,
  db
}) => {
  // UTC+14 and UTC-11 are 25 hours apart, so their calendar days always differ.
  const aheadZone = "Pacific/Kiritimati";
  const behindZone = "Pacific/Niue";
  const aheadToday = datetime.today(aheadZone).toString();
  const behindToday = datetime.today(behindZone).toString();
  expect(aheadToday > behindToday).toBe(true);

  await seedBatch({ db }, async (trx) => {
    await trx
      .updateTable("company")
      .set({ timezone: aheadZone })
      .where("id", "=", company.companyId)
      .execute();
    await trx
      .updateTable("company")
      .set({ timezone: behindZone })
      .where("id", "=", otherCompany.companyId)
      .execute();
  });

  // Behind-zone's today is historical for the ahead-zone company.
  expect(
    await getInventoryReconciliationEligibility(
      db,
      company.companyId,
      behindToday
    )
  ).toMatchObject({
    allowed: false,
    code: "HISTORICAL_VALUATION_UNVERIFIED",
    companyToday: aheadToday
  });
  expect(
    await getInventoryReconciliationEligibility(
      db,
      company.companyId,
      aheadToday
    )
  ).toEqual({
    allowed: true,
    companyToday: aheadToday
  });

  // Ahead-zone's today is in the future for the behind-zone company.
  expect(
    await getInventoryReconciliationEligibility(
      db,
      otherCompany.companyId,
      aheadToday
    )
  ).toMatchObject({
    allowed: false,
    code: "FUTURE_AS_OF_DATE",
    companyToday: behindToday
  });
  expect(
    await getInventoryReconciliationEligibility(
      db,
      otherCompany.companyId,
      behindToday
    )
  ).toEqual({
    allowed: true,
    companyToday: behindToday
  });
});

test("current-day valuation with uncovered positive job receipt units is refused without affecting other companies", async ({
  company: f,
  otherCompany,
  db,
  client
}) => {
  await stampCutover(f);
  await stampCutover(otherCompany);
  await seedBatch(f, (trx) =>
    trx
      .updateTable("itemCost")
      .set({ costingMethod: "FIFO" })
      .where("companyId", "=", f.companyId)
      .where("itemId", "=", f.assemblyId)
      .execute()
  );

  // D7 scenario: $100 outside processing for 10 units, completed 5 then 10
  // cumulative. Live completions now cover all 10 units after the Task 6
  // output-cost fix, so drop the second output cost layer to simulate pre-fix
  // books with 5 uncovered receipt units and prove the M3 guard still blocks.
  const order = await outsideProcessingOrder(f, {
    thenInHouse: true,
    unitPrice: 10
  });
  await receive(f, order.purchaseOrderId, 10);

  expect(
    (
      await completeJobOp(operationContext(f, client, USER), {
        jobId: order.jobId,
        quantityComplete: 5,
        locationId: f.locationId
      })
    ).unwrap().warning
  ).toBeFalsy();
  expect(
    (
      await completeJobOp(operationContext(f, client, USER), {
        jobId: order.jobId,
        quantityComplete: 10,
        locationId: f.locationId
      })
    ).unwrap().warning
  ).toBeFalsy();

  const outputLayers = await db
    .selectFrom("costLedger")
    .select("id")
    .where("companyId", "=", f.companyId)
    .where("documentType", "=", "Job Receipt")
    .where("documentId", "=", order.jobId)
    .where("itemLedgerType", "=", "Output")
    .where("costLedgerType", "=", "Direct Cost")
    .where("adjustment", "=", false)
    .orderBy("createdAt", "desc")
    .execute();
  if (outputLayers.length > 1) {
    await db
      .deleteFrom("costLedger")
      .where("companyId", "=", f.companyId)
      .where("id", "=", outputLayers[0]!.id)
      .execute();
  }

  const eligibility = await getInventoryReconciliationEligibility(
    db,
    f.companyId,
    f.today
  );
  expect(eligibility).toMatchObject({
    allowed: false,
    code: "MISSING_COST_COVERAGE",
    companyToday: f.today,
    uncoveredJobReceiptCount: 1,
    uncoveredUnits: 5
  });

  const seqBefore = await journalSequenceNext(db, f.companyId);
  const result = await createInventoryReconciliationJournal(
    client,
    db,
    f.companyId,
    { asOfDate: f.today, userId: USER }
  );
  expect(result.data).toBeNull();
  expect(result.error?.message).toMatch(/uncovered unit/i);
  expect(await draftReconciliationJournals(db, f.companyId)).toHaveLength(0);
  expect(await journalSequenceNext(db, f.companyId)).toBe(seqBefore);

  // Tenant isolation: another clean company is unaffected.
  const otherEligibility = await getInventoryReconciliationEligibility(
    db,
    otherCompany.companyId,
    otherCompany.today
  );
  expect(otherEligibility).toEqual({
    allowed: true,
    companyToday: otherCompany.today
  });
});

test.for([
  { unitPrice: 12, expectedAllowed: false },
  { unitPrice: 8, expectedAllowed: false },
  { unitPrice: 10, expectedAllowed: true }
])(
  "standard-cost job with actual unit cost $unitPrice vs 10 standard sets eligibility=$expectedAllowed",
  async ({ unitPrice, expectedAllowed }, { company: f, db, client }) => {
    await stampCutover(f);
    const order = await postStandardCostJob(f, unitPrice);
    // Simulate an older output layer that recorded actual cost at receipt.
    if (!expectedAllowed) {
      await db
        .updateTable("costLedger")
        .set({ cost: 10 * unitPrice, nominalCost: 10 * unitPrice })
        .where("companyId", "=", f.companyId)
        .where("documentType", "=", "Job Receipt")
        .where("documentId", "=", order.jobId)
        .where("itemLedgerType", "=", "Output")
        .where("costLedgerType", "=", "Direct Cost")
        .where("adjustment", "=", false)
        .execute();
    }

    const eligibility = await getInventoryReconciliationEligibility(
      db,
      f.companyId,
      f.today
    );
    if (!expectedAllowed) {
      expect(eligibility).toMatchObject({
        allowed: false,
        code: "STANDARD_COST_JOB_MISMATCH",
        companyToday: f.today,
        standardCostMismatchCount: 1
      });
      const seqBefore = await journalSequenceNext(db, f.companyId);
      const response = await createInventoryReconciliationJournal(
        client,
        db,
        f.companyId,
        { asOfDate: f.today, userId: USER }
      );
      expect(response.data).toBeNull();
      expect(response.error?.message).toMatch(/standard-cost job/i);
      expect(await draftReconciliationJournals(db, f.companyId)).toHaveLength(
        0
      );
      expect(await journalSequenceNext(db, f.companyId)).toBe(seqBefore);
    } else {
      expect(eligibility).toEqual({
        allowed: true,
        companyToday: f.today
      });
    }
  }
);

test("a missing inventory debit blocks reconciliation even if the layer matches the current standard", async ({
  company: f,
  db
}) => {
  await stampCutover(f);
  const order = await postStandardCostJob(f, 10);
  // A layer from another transaction cannot borrow the original receipt's debit.
  await db
    .updateTable("costLedger")
    .set({ createdAt: sql`"createdAt" + INTERVAL '1 minute'` })
    .where("companyId", "=", f.companyId)
    .where("documentId", "=", order.jobId)
    .where("documentType", "=", "Job Receipt")
    .where("itemLedgerType", "=", "Output")
    .execute();
  expect(
    await getInventoryReconciliationEligibility(db, f.companyId, f.today)
  ).toMatchObject({
    allowed: false,
    code: "STANDARD_COST_JOB_MISMATCH",
    standardCostMismatchCount: 1
  });
});

test("each same-day receipt uses its original standard even when errors cancel across the job", async ({
  company: f,
  db,
  client
}) => {
  await stampCutover(f);
  await setStandardCost(f, 10);
  const order = await outsideProcessingOrder(f, {
    thenInHouse: true,
    unitPrice: 12
  });
  await receive(f, order.purchaseOrderId, 10);
  const ctx = operationContext(f, client, USER);
  const job = { jobId: order.jobId, locationId: f.locationId };
  (
    await completeJobOp(ctx, {
      ...job,
      quantityComplete: 5,
      completionMode: "partial"
    })
  ).unwrap();
  await setStandardCost(f, 18);
  (
    await completeJobOp(ctx, {
      ...job,
      quantityComplete: 10,
      completionMode: "final"
    })
  ).unwrap();
  expect(
    await getInventoryReconciliationEligibility(db, f.companyId, f.today)
  ).toEqual({ allowed: true, companyToday: f.today });

  // Both receipts still add to $140, but the first is $20 high and the second $20 low.
  await db
    .updateTable("costLedger")
    .set({ cost: 70 })
    .where("companyId", "=", f.companyId)
    .where("documentId", "=", order.jobId)
    .where("documentType", "=", "Job Receipt")
    .where("itemLedgerType", "=", "Output")
    .execute();
  expect(
    await getInventoryReconciliationEligibility(db, f.companyId, f.today)
  ).toMatchObject({
    allowed: false,
    code: "STANDARD_COST_JOB_MISMATCH",
    standardCostMismatchCount: 1
  });
});

test("verified current-day control creates one balanced draft, ignores unrelated manual drafts, and blocks duplicate drafts", async ({
  db,
  client
}) => {
  const f = await setupVerifiedCurrentDayVariance(db);
  const ctx = operationContext(
    { companyId: f.companyId, groupId: f.groupId, db },
    client,
    USER
  );

  // An unrelated Draft manual journal on the same date must not block
  // reconciliation.
  await db
    .insertInto("journal")
    .values({
      companyId: f.companyId,
      journalEntryId: `${f.prefix}-UNRELATED-DRAFT`,
      description: "Unrelated month-end accrual",
      postingDate: f.today,
      sourceType: "Manual",
      status: "Draft",
      createdBy: USER
    })
    .execute();

  const eligibility = (
    await getInventoryReconciliationEligibilityOp(ctx, { asOfDate: f.today })
  ).unwrap();
  expect(eligibility).toEqual({ allowed: true, companyToday: f.today });

  const initialDraft = (
    await getInventoryReconciliationDraftOp(ctx, { asOfDate: f.today })
  ).unwrap();
  expect(initialDraft).toBeNull();

  const seqBefore = await journalSequenceNext(db, f.companyId);
  const created = (
    await createInventoryReconciliationJournalOp(ctx, { asOfDate: f.today })
  ).unwrap();

  // Exactly 1 sequence number allocated, 1 Draft reconciliation journal created.
  expect(await journalSequenceNext(db, f.companyId)).toBe(seqBefore + 1);
  const drafts = await draftReconciliationJournals(db, f.companyId, f.today);
  expect(drafts).toHaveLength(1);
  expect(drafts[0]).toMatchObject({
    id: created.journalId,
    postingDate: f.today,
    status: "Draft",
    description: inventoryReconciliationDescription(f.today)
  });

  // Lines balance to zero and debit Inventory by +15.
  const lines = await db
    .selectFrom("journalLine")
    .select(["accountId", "amount"])
    .where("companyId", "=", f.companyId)
    .where("journalId", "=", created.journalId)
    .orderBy("amount", "desc")
    .execute();
  expect(lines.map((l) => [l.accountId, Number(l.amount)])).toEqual([
    [f.account("inventory"), 15],
    [f.account("filler"), -15]
  ]);

  // Draft lookup now surfaces the existing draft to the workbench loader.
  const foundDraft = (
    await getInventoryReconciliationDraftOp(ctx, { asOfDate: f.today })
  ).unwrap();
  expect(foundDraft).toMatchObject({
    id: created.journalId,
    journalEntryId: drafts[0]!.journalEntryId
  });

  // A second submission for the same date must be refused without consuming a
  // sequence number or inserting a second draft.
  const second = await createInventoryReconciliationJournal(
    client,
    db,
    f.companyId,
    { asOfDate: f.today, userId: USER }
  );
  expect(second.data).toBeNull();
  expect(second.error?.message).toContain(drafts[0]!.journalEntryId);
  expect(
    await draftReconciliationJournals(db, f.companyId, f.today)
  ).toHaveLength(1);
  expect(await journalSequenceNext(db, f.companyId)).toBe(seqBefore + 1);
});

test("zero-variance verified current-day reconciliation is refused before sequence allocation", async ({
  db,
  client
}) => {
  const f = await createUnbookedCompany(db);
  await db
    .updateTable("accountDefault")
    .set({ scrapAccount: f.account("scrap") })
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  const enabled = await invokePosting(
    handlesOf(f.ctx),
    "activate-accounting",
    {
      companyId: f.companyId,
      cutoverDate: f.cutoverDate,
      confirmation: f.companyName
    },
    activateAccounting
  );
  expect(enabled.error).toBeFalsy();
  await receiveFiveParts(f, { id: "balanced", unitPrice: 10 });

  const seqBefore = await journalSequenceNext(db, f.companyId);
  const result = await createInventoryReconciliationJournal(
    client,
    db,
    f.companyId,
    { asOfDate: f.today, userId: USER }
  );
  expect(result.data).toBeNull();
  expect(result.error?.message).toMatch(/variance is zero/i);
  expect(await draftReconciliationJournals(db, f.companyId)).toHaveLength(0);
  expect(await journalSequenceNext(db, f.companyId)).toBe(seqBefore);
});

test("concurrent duplicate reconciliation submission blocks on the advisory lock and creates exactly one draft", async ({
  connect,
  db,
  client
}) => {
  const f = await setupVerifiedCurrentDayVariance(db);
  const seqBefore = await journalSequenceNext(db, f.companyId);

  // Deterministic two-connection interleaving: hold conn1 inside the locked
  // transaction right after reading accountDefault while conn2 tries to enter
  // the same lock and blocks until conn1 commits.
  const conn1 = await connect();
  const conn2 = await connect();
  const [pid1, pid2] = await Promise.all([
    backendPid(conn1),
    backendPid(conn2)
  ]);

  let secondCall:
    | ReturnType<typeof createInventoryReconciliationJournal>
    | undefined;
  let secondFinished = false;
  const pausedConn1 = pausingAfterSelect(conn1, "accountDefault", async () => {
    secondCall = createInventoryReconciliationJournal(
      client,
      conn2,
      f.companyId,
      { asOfDate: f.today, userId: USER }
    ).finally(() => {
      secondFinished = true;
    });
    await waitUntilBlocked(db, pid1, pid2, () => secondFinished);
    expect(
      secondFinished,
      "second submission must wait on the company reconciliation advisory lock"
    ).toBe(false);
  });

  const firstResult = await createInventoryReconciliationJournal(
    client,
    pausedConn1,
    f.companyId,
    { asOfDate: f.today, userId: USER }
  );
  if (!secondCall) {
    throw new Error("Expected second concurrent submission to start");
  }
  const secondResult = await secondCall;

  const drafts = await draftReconciliationJournals(db, f.companyId, f.today);
  expect(drafts).toHaveLength(1);
  expect(firstResult).toEqual({
    data: { journalId: drafts[0]!.id },
    error: null
  });
  expect(secondResult.data).toBeNull();
  expect(secondResult.error?.message).toMatch(/already exists/i);
  expect(await journalSequenceNext(db, f.companyId)).toBe(seqBefore + 1);
  expect(
    await findInventoryReconciliationDraft(db, f.companyId, f.today)
  ).toMatchObject({
    id: drafts[0]!.id
  });
});

test(
  "two simultaneous reconciliation submissions across repeated race rounds never duplicate drafts or sequences",
  async ({ db, client }) => {
    const rounds = raceRounds(4);
    await race({
      rounds,
      setup: async () => {
        const f = await setupVerifiedCurrentDayVariance(db);
        const seqBefore = await journalSequenceNext(db, f.companyId);
        return { f, seqBefore };
      },
      operations: {
        first: (conn, { f }) =>
          createInventoryReconciliationJournal(client, conn, f.companyId, {
            asOfDate: f.today,
            userId: USER
          }),
        second: (conn, { f }) =>
          createInventoryReconciliationJournal(client, conn, f.companyId, {
            asOfDate: f.today,
            userId: USER
          })
      },
      invariant: async ({ f, seqBefore }, outcomes) => {
        expect(deadlocked(outcomes)).toEqual([]);
        expect(succeeded(outcomes)).toHaveLength(1);
        expect(unexpectedRefusals(outcomes, /already exists/i)).toEqual([]);
        expect(
          await draftReconciliationJournals(db, f.companyId, f.today)
        ).toHaveLength(1);
        expect(await journalSequenceNext(db, f.companyId)).toBe(seqBefore + 1);
      }
    });
  },
  raceTimeout(raceRounds(4), 3_000)
);

test("C1 positive control: native FIFO receipts after activation retain $40 COGS and $60 inventory", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  await db
    .updateTable("accountDefault")
    .set({ scrapAccount: f.account("scrap") })
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();

  const enabled = await invokePosting(
    handlesOf(f.ctx),
    "activate-accounting",
    {
      companyId: f.companyId,
      cutoverDate: f.cutoverDate,
      confirmation: f.companyName
    },
    activateAccounting
  );
  expect(enabled.error).toBeFalsy();

  await receiveFiveParts(f, { id: "old", unitPrice: 8 });
  await receiveFiveParts(f, { id: "new", unitPrice: 12 });
  expect(await glBalance(f, "inventory")).toBe(100);

  await shipFiveParts(f);
  expect(await glBalance(f, "cogs")).toBe(40);
  expect(await glBalance(f, "inventory")).toBe(60);

  const valuation = await sql<{
    totalValue: string | number;
  }>`SELECT COALESCE(SUM("totalValue"), 0) AS "totalValue" FROM get_inventory_valuation(${f.companyId}) WHERE "itemId" = ${f.partId}`.execute(
    db
  );
  expect(Number(valuation.rows[0]?.totalValue ?? 0)).toBe(60);
});

// ---------------------------------------------------------------------------
// M2 (Task 8): Historical FIFO, LIFO, and serial inventory cost layer preservation
// ---------------------------------------------------------------------------

async function inventoryValuationForItem(
  db: Db,
  companyId: string,
  itemId: string
): Promise<number> {
  const result = await sql<{
    totalValue: string | number;
  }>`SELECT COALESCE(SUM("totalValue"), 0) AS "totalValue" FROM get_inventory_valuation(${companyId}) WHERE "itemId" = ${itemId}`.execute(
    db
  );
  return Number(result.rows[0]?.totalValue ?? 0);
}

async function shipPartsQuantity(
  f: UnbookedCompany | Company,
  {
    key,
    itemId = f.partId,
    quantity,
    trackedEntityId
  }: {
    key: string;
    itemId?: string;
    quantity: number;
    trackedEntityId?: string;
  }
): Promise<string> {
  const salesOrderId = `${f.prefix}-so-${key}`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("salesOrder")
      .values({
        id: salesOrderId,
        salesOrderId: `SO-${key}`,
        customerId: f.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesOrderShipment")
      .values({ id: salesOrderId, companyId: f.companyId })
      .execute();
    await trx
      .insertInto("salesOrderLine")
      .values({
        salesOrderId,
        salesOrderLineType: "Part",
        itemId,
        saleQuantity: quantity,
        unitPrice: 25,
        methodType: "Pull from Inventory",
        unitOfMeasureCode: "EA",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  const shipment = unwrap(
    await invokeCreate(handlesOf(f.ctx), {
      type: "shipmentFromSalesOrder",
      salesOrderId,
      locationId: f.locationId
    })
  );
  if (trackedEntityId) {
    const shipmentLine = await f.db
      .selectFrom("shipmentLine")
      .select("id")
      .where("companyId", "=", f.companyId)
      .where("shipmentId", "=", shipment.id)
      .executeTakeFirstOrThrow();
    await f.db
      .updateTable("trackedEntity")
      .set({
        attributes: {
          Shipment: shipment.id,
          "Shipment Line": shipmentLine.id
        }
      })
      .where("companyId", "=", f.companyId)
      .where("id", "=", trackedEntityId)
      .execute();
  }
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-shipment",
      { type: "post", shipmentId: shipment.id },
      postShipment
    )
  );
  return shipment.id;
}

async function prepareAndActivate(
  f: UnbookedCompany,
  options: {
    preservePreCutoverLayers?: boolean;
    inventoryDebit: number;
    grniCredit?: number;
    payablesCredit?: number;
    retainedEarningsCredit?: number;
    expectedInventoryTotal?: number;
    expectedInventoryByAccount?: Record<string, number>;
  }
) {
  await f.db
    .updateTable("accountDefault")
    .set({ scrapAccount: f.account("scrap") })
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();

  const lines: { accountId: string; debit: number; credit: number }[] = [];
  if (options.inventoryDebit > 0) {
    lines.push({
      accountId: f.account("inventory"),
      debit: options.inventoryDebit,
      credit: 0
    });
  }
  if (options.grniCredit && options.grniCredit > 0) {
    lines.push({
      accountId: f.account("grni"),
      debit: 0,
      credit: options.grniCredit
    });
  }
  if (options.payablesCredit && options.payablesCredit > 0) {
    lines.push({
      accountId: f.account("payables"),
      debit: 0,
      credit: options.payablesCredit
    });
  }
  if (
    options.retainedEarningsCredit !== undefined &&
    options.retainedEarningsCredit !== 0
  ) {
    lines.push({
      accountId: f.account("retained-earnings"),
      debit:
        options.retainedEarningsCredit < 0
          ? -options.retainedEarningsCredit
          : 0,
      credit:
        options.retainedEarningsCredit > 0 ? options.retainedEarningsCredit : 0
    });
  }
  await saveOpeningTrialBalance(f.db, {
    companyId: f.companyId,
    cutoverDate: f.cutoverDate,
    userId: USER,
    lines
  });
  return invokePosting(
    handlesOf(f.ctx),
    "activate-accounting",
    {
      companyId: f.companyId,
      cutoverDate: f.cutoverDate,
      confirmation: f.companyName,
      ...(options.preservePreCutoverLayers !== undefined
        ? { preservePreCutoverLayers: options.preservePreCutoverLayers }
        : {}),
      ...(options.expectedInventoryTotal !== undefined
        ? { expectedInventoryTotal: options.expectedInventoryTotal }
        : {}),
      ...(options.expectedInventoryByAccount !== undefined
        ? { expectedInventoryByAccount: options.expectedInventoryByAccount }
        : {})
    },
    activateAccounting
  );
}

async function postPurchaseInvoiceForOrderLine(
  f: UnbookedCompany,
  {
    id,
    purchaseOrderId,
    purchaseOrderLineId,
    quantity,
    unitPrice,
    postingDate = f.today
  }: {
    id: string;
    purchaseOrderId: string;
    purchaseOrderLineId: string;
    quantity: number;
    unitPrice: number;
    postingDate?: string;
  }
): Promise<string> {
  const invoiceId = `${f.prefix}-${id}`;
  await seedBatch(f, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: f.supplierId, companyId: f.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseInvoice")
      .values({
        id: invoiceId,
        invoiceId: id.toUpperCase(),
        supplierId: f.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        postingDate,
        dateIssued: postingDate,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseInvoiceDelivery")
      .values({ id: invoiceId, companyId: f.companyId })
      .execute();
    await trx
      .insertInto("purchaseInvoiceLine")
      .values({
        invoiceId,
        invoiceLineType: "Part",
        itemId: f.partId,
        purchaseOrderId,
        purchaseOrderLineId,
        quantity,
        supplierUnitPrice: unitPrice,
        exchangeRate: 1,
        conversionFactor: 1,
        inventoryUnitOfMeasureCode: "EA",
        purchaseUnitOfMeasureCode: "EA",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-purchase-invoice",
      { type: "post", invoiceId },
      postPurchaseInvoice
    )
  );
  return invoiceId;
}

test("M2 FIFO preserve mode keeps historical cost tiers intact ($40 COGS, $60 inventory), while explicit reset control blends ($50/$50)", async ({
  db
}) => {
  // 1. Preserve mode: 5 @ $8 ($40) + 5 @ $12 ($60) -> ship 5 -> COGS = $40, inventory = $60.
  const preserved = await createUnbookedCompany(db);
  await receiveFiveParts(preserved, { id: "old", unitPrice: 8 });
  await receiveFiveParts(preserved, { id: "new", unitPrice: 12 });
  await moveBeforeCutover(preserved);

  const valuation = await getCutoverInventoryValuation(db, {
    companyId: preserved.companyId,
    cutoverDate: preserved.cutoverDate
  });
  expect(valuation.total).toBe(100);

  unwrap(
    await prepareAndActivate(preserved, {
      preservePreCutoverLayers: true,
      inventoryDebit: 100,
      grniCredit: 100,
      expectedInventoryTotal: 100,
      expectedInventoryByAccount: { [preserved.account("inventory")]: 100 }
    })
  );
  expect(await glBalance(preserved, "inventory")).toBe(100);

  const openAfterCutover = await db
    .selectFrom("costLedger")
    .select(["quantity", "cost", "remainingQuantity", "postingDate"])
    .where("companyId", "=", preserved.companyId)
    .where("itemId", "=", preserved.partId)
    .where("remainingQuantity", ">", 0)
    .orderBy("postingDate")
    .orderBy("createdAt")
    .execute();
  expect(
    openAfterCutover.map((row) => ({
      quantity: Number(row.quantity),
      cost: Number(row.cost),
      remainingQuantity: Number(row.remainingQuantity),
      postingDate: String(row.postingDate)
    }))
  ).toEqual([
    {
      quantity: 5,
      cost: 40,
      remainingQuantity: 5,
      postingDate: preserved.beforeCutover
    },
    {
      quantity: 5,
      cost: 60,
      remainingQuantity: 5,
      postingDate: preserved.beforeCutover
    }
  ]);

  await shipFiveParts(preserved);
  expect(await glBalance(preserved, "cogs")).toBe(40);
  expect(await glBalance(preserved, "inventory")).toBe(60);
  expect(await openLayersValue(preserved)).toBe(60);
  expect(
    await inventoryValuationForItem(db, preserved.companyId, preserved.partId)
  ).toBe(60);

  // 2. Explicit reset control (preservePreCutoverLayers: false): blends to $50/$50.
  const reset = await createUnbookedCompany(db);
  await receiveFiveParts(reset, { id: "old", unitPrice: 8 });
  await receiveFiveParts(reset, { id: "new", unitPrice: 12 });
  await moveBeforeCutover(reset);
  unwrap(
    await prepareAndActivate(reset, {
      preservePreCutoverLayers: false,
      inventoryDebit: 100,
      grniCredit: 100,
      expectedInventoryTotal: 100
    })
  );
  await shipFiveParts(reset);
  expect(await glBalance(reset, "cogs")).toBe(50);
  expect(await glBalance(reset, "inventory")).toBe(50);
  expect(await openLayersValue(reset)).toBe(50);
  expect(
    await inventoryValuationForItem(db, reset.companyId, reset.partId)
  ).toBe(50);
});

test("M2 LIFO preserve mode relieves the newest $60 tier first ($60 COGS, $40 inventory)", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  await db
    .updateTable("itemCost")
    .set({ costingMethod: "LIFO" })
    .where("companyId", "=", f.companyId)
    .where("itemId", "=", f.partId)
    .execute();

  await receiveFiveParts(f, { id: "old", unitPrice: 8 });
  await receiveFiveParts(f, { id: "new", unitPrice: 12 });
  await moveBeforeCutover(f);

  unwrap(
    await prepareAndActivate(f, {
      preservePreCutoverLayers: true,
      inventoryDebit: 100,
      grniCredit: 100
    })
  );

  await shipFiveParts(f);
  expect(await glBalance(f, "cogs")).toBe(60);
  expect(await glBalance(f, "inventory")).toBe(40);
  expect(await openLayersValue(f)).toBe(40);
  expect(await inventoryValuationForItem(db, f.companyId, f.partId)).toBe(40);
});

// Historical layers can lack a source document. Live postings require its ID.
function importedCostLayer(layer: {
  companyId: string;
  itemId: string;
  itemLedgerType: "Purchase" | "Positive Adjmt.";
  postingDate: string;
  createdAt?: string;
  trackedEntityId?: string;
  quantity: number;
  cost: number;
}): ReturnType<typeof buildCostLedgerRow> {
  return {
    ...layer,
    costLedgerType: "Direct Cost",
    adjustment: false,
    documentType: null,
    documentId: null,
    remainingQuantity: layer.quantity
  };
}

test("M2 preserves deterministic same-day tie ordering via sourceOrder and refuses ambiguous same-day ties", async ({
  db
}) => {
  // 1. Imported same-day layers sharing an identical timestamp with explicit
  //    intraDaySequence metadata (1 = $8 tier, 2 = $12 tier) preserve exact
  //    order into live calculateCOGS even though the $12 row was inserted first.
  const ordered = await createUnbookedCompany(db);
  const tiedTimestamp = `${ordered.beforeCutover}T12:00:00.000Z`;
  await seedBatch(ordered, async (trx) => {
    const insertedLayers = await trx
      .insertInto("costLedger")
      .values([
        importedCostLayer({
          itemLedgerType: "Purchase",
          itemId: ordered.partId,
          postingDate: ordered.beforeCutover,
          quantity: 5,
          cost: 60,
          companyId: ordered.companyId,
          createdAt: tiedTimestamp
        }),
        importedCostLayer({
          itemLedgerType: "Purchase",
          itemId: ordered.partId,
          postingDate: ordered.beforeCutover,
          quantity: 5,
          cost: 40,
          companyId: ordered.companyId,
          createdAt: tiedTimestamp
        })
      ])
      .returning("id")
      .execute();
    await trx
      .insertInto("itemLedger")
      .values([
        buildItemLedgerRow({
          postingDate: ordered.beforeCutover,
          entryType: "Purchase",
          documentType: null,
          documentId: null,
          itemId: ordered.partId,
          locationId: ordered.locationId,
          storageUnitId: null,
          trackedEntityId: null,
          quantity: 5,
          companyId: ordered.companyId,
          createdBy: USER
        }),
        buildItemLedgerRow({
          postingDate: ordered.beforeCutover,
          entryType: "Purchase",
          documentType: null,
          documentId: null,
          itemId: ordered.partId,
          locationId: ordered.locationId,
          storageUnitId: null,
          trackedEntityId: null,
          quantity: 5,
          companyId: ordered.companyId,
          createdBy: USER
        })
      ])
      .execute();
    await trx
      .insertInto("externalIntegrationMapping")
      .values([
        {
          companyId: ordered.companyId,
          integration: "migration:sage50",
          entityType: "openingInventoryLayer",
          entityId: insertedLayers[0]!.id,
          externalId: "TIER-2",
          metadata: { intraDaySequence: 2 }
        },
        {
          companyId: ordered.companyId,
          integration: "migration:sage50",
          entityType: "openingInventoryLayer",
          entityId: insertedLayers[1]!.id,
          externalId: "TIER-1",
          metadata: { intraDaySequence: 1 }
        }
      ])
      .execute();
  });

  // Imported opening layers MUST require preservePreCutoverLayers: true.
  const withoutPreserve = await prepareAndActivate(ordered, {
    preservePreCutoverLayers: false,
    inventoryDebit: 100,
    retainedEarningsCredit: 100
  });
  expect(withoutPreserve.error?.message).toMatch(/preservePreCutoverLayers/i);

  unwrap(
    await prepareAndActivate(ordered, {
      preservePreCutoverLayers: true,
      inventoryDebit: 100,
      retainedEarningsCredit: 100
    })
  );
  await shipFiveParts(ordered);
  expect(await glBalance(ordered, "cogs")).toBe(40);
  expect(await glBalance(ordered, "inventory")).toBe(60);

  // 2. Same-day layers with identical createdAt, differing costs, and NO
  //    explicit sourceOrder must be refused as ambiguous.
  const ambiguous = await createUnbookedCompany(db);
  await receiveFiveParts(ambiguous, { id: "old", unitPrice: 8 });
  await receiveFiveParts(ambiguous, { id: "new", unitPrice: 12 });
  await moveBeforeCutover(ambiguous);
  await seedBatch(ambiguous, (trx) =>
    trx
      .updateTable("costLedger")
      .set({ createdAt: `${ambiguous.beforeCutover}T09:00:00.000Z` })
      .where("companyId", "=", ambiguous.companyId)
      .where("itemId", "=", ambiguous.partId)
      .execute()
  );

  const refused = await prepareAndActivate(ambiguous, {
    preservePreCutoverLayers: true,
    inventoryDebit: 100,
    grniCredit: 100
  });
  expect(refused.error?.message).toMatch(/ambiguous/i);
  const settings = await db
    .selectFrom("companySettings")
    .select("accountingCutoverDate")
    .where("id", "=", ambiguous.companyId)
    .executeTakeFirstOrThrow();
  expect(settings.accountingCutoverDate).toBeNull();
});

test("M2 preserves partially used pre-cutover tiers and relieves exact remainder across cutover", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  await receiveFiveParts(f, { id: "old", unitPrice: 8 });
  await receiveFiveParts(f, { id: "new", unitPrice: 12 });
  // Consume 2 units from the $8 tier BEFORE cutover -> 3 @ $8 ($24) + 5 @ $12 ($60) = $84.
  await shipPartsQuantity(f, { key: "pre", quantity: 2 });
  await moveBeforeCutover(f);

  const valuation = await getCutoverInventoryValuation(db, {
    companyId: f.companyId,
    cutoverDate: f.cutoverDate
  });
  expect(valuation.total).toBe(84);

  unwrap(
    await prepareAndActivate(f, {
      preservePreCutoverLayers: true,
      inventoryDebit: 84,
      grniCredit: 100,
      retainedEarningsCredit: -16,
      expectedInventoryTotal: 84
    })
  );

  // Ship 4 units after cutover -> relieves remaining 3 @ $8 ($24) + 1 @ $12 ($12) = $36 COGS.
  await shipPartsQuantity(f, { key: "post", quantity: 4 });
  expect(await glBalance(f, "cogs")).toBe(36);
  expect(await glBalance(f, "inventory")).toBe(48);
  expect(await openLayersValue(f)).toBe(48);
  expect(await inventoryValuationForItem(db, f.companyId, f.partId)).toBe(48);
});

test("M2 preserves serial-tracked cost layers and relieves each serial unit at its exact unit cost", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  const serialItemId = `${f.prefix}-serial-part`;
  const sn1Id = `${f.prefix}-sn-1`;
  const sn2Id = `${f.prefix}-sn-2`;

  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("item")
      .values({
        id: serialItemId,
        readableId: `${f.prefix}-SER`,
        name: "Serialized Spindle",
        type: "Part",
        itemTrackingType: "Serial",
        replenishmentSystem: "Buy",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("itemCost")
      .set({ costingMethod: "FIFO", unitCost: 175 })
      .where("companyId", "=", f.companyId)
      .where("itemId", "=", serialItemId)
      .execute();
    await trx
      .insertInto("trackedEntity")
      .values([
        {
          id: sn1Id,
          readableId: "SN-001",
          itemId: serialItemId,
          quantity: 1,
          status: "Available",
          sourceDocument: "Item",
          sourceDocumentId: serialItemId,
          companyId: f.companyId,
          createdBy: USER
        },
        {
          id: sn2Id,
          readableId: "SN-002",
          itemId: serialItemId,
          quantity: 1,
          status: "Available",
          sourceDocument: "Item",
          sourceDocumentId: serialItemId,
          companyId: f.companyId,
          createdBy: USER
        }
      ])
      .execute();
    await trx
      .insertInto("itemLedger")
      .values([
        buildItemLedgerRow({
          postingDate: f.beforeCutover,
          entryType: "Positive Adjmt.",
          documentType: null,
          documentId: null,
          itemId: serialItemId,
          locationId: f.locationId,
          storageUnitId: null,
          trackedEntityId: sn1Id,
          quantity: 1,
          companyId: f.companyId,
          createdBy: USER
        }),
        buildItemLedgerRow({
          postingDate: f.beforeCutover,
          entryType: "Positive Adjmt.",
          documentType: null,
          documentId: null,
          itemId: serialItemId,
          locationId: f.locationId,
          storageUnitId: null,
          trackedEntityId: sn2Id,
          quantity: 1,
          companyId: f.companyId,
          createdBy: USER
        })
      ])
      .execute();
    await trx
      .insertInto("costLedger")
      .values([
        importedCostLayer({
          itemLedgerType: "Positive Adjmt.",
          itemId: serialItemId,
          postingDate: f.beforeCutover,
          quantity: 1,
          cost: 100,
          trackedEntityId: sn1Id,
          companyId: f.companyId,
          createdAt: `${f.beforeCutover}T08:00:00.000Z`
        }),
        importedCostLayer({
          itemLedgerType: "Positive Adjmt.",
          itemId: serialItemId,
          postingDate: f.beforeCutover,
          quantity: 1,
          cost: 250,
          trackedEntityId: sn2Id,
          companyId: f.companyId,
          createdAt: `${f.beforeCutover}T08:05:00.000Z`
        })
      ])
      .execute();
  });

  unwrap(
    await prepareAndActivate(f, {
      preservePreCutoverLayers: true,
      inventoryDebit: 350,
      retainedEarningsCredit: 350,
      expectedInventoryTotal: 350
    })
  );

  // Ship the NEWER serial unit SN-002 ($250) first under FIFO — specific
  // identification must relieve SN-002's exact $250 layer and leave SN-001 ($100).
  await shipPartsQuantity(f, {
    key: "serial-2",
    itemId: serialItemId,
    quantity: 1,
    trackedEntityId: sn2Id
  });
  expect(await glBalance(f, "cogs")).toBe(250);
  expect(await glBalance(f, "inventory")).toBe(100);
  expect(await inventoryValuationForItem(db, f.companyId, serialItemId)).toBe(
    100
  );

  const remainingLayers = await db
    .selectFrom("costLedger")
    .select(["trackedEntityId", "remainingQuantity", "cost"])
    .where("companyId", "=", f.companyId)
    .where("itemId", "=", serialItemId)
    .where("remainingQuantity", ">", 0)
    .execute();
  expect(
    remainingLayers.map((row) => ({
      trackedEntityId: row.trackedEntityId,
      remainingQuantity: Number(row.remainingQuantity),
      cost: Number(row.cost)
    }))
  ).toEqual([{ trackedEntityId: sn1Id, remainingQuantity: 1, cost: 100 }]);
});

test("M2 preserves pre-cutover child invoice cost adjustments and attaches later post-cutover invoice variances to preserved layers", async ({
  db
}) => {
  // 1. Pre-cutover Purchase Invoice adjustment (+$10 on 5 @ $8 tier) + 5 @ $12 tier -> $110 opening.
  const preAdj = await createUnbookedCompany(db);
  const poLine1 = await receiveFiveParts(preAdj, { id: "po-1", unitPrice: 8 });
  await receiveFiveParts(preAdj, { id: "po-2", unitPrice: 12 });
  await postPurchaseInvoiceForOrderLine(preAdj, {
    id: "pinv-1",
    purchaseOrderId: `${preAdj.prefix}-po-1`,
    purchaseOrderLineId: poLine1,
    quantity: 5,
    unitPrice: 10
  });
  await moveBeforeCutover(preAdj);
  await seedBatch(preAdj, (trx) =>
    trx
      .updateTable("purchaseInvoice")
      .set({
        postingDate: preAdj.beforeCutover,
        dateIssued: preAdj.beforeCutover
      })
      .where("companyId", "=", preAdj.companyId)
      .execute()
  );

  const valuation = await getCutoverInventoryValuation(db, {
    companyId: preAdj.companyId,
    cutoverDate: preAdj.cutoverDate
  });
  expect(valuation.total).toBe(110);

  unwrap(
    await prepareAndActivate(preAdj, {
      preservePreCutoverLayers: true,
      inventoryDebit: 110,
      grniCredit: 60,
      payablesCredit: 50,
      expectedInventoryTotal: 110
    })
  );

  // Child adjustment must be reattached to the new preserved opening layer.
  const openChildren = await db
    .selectFrom("costLedger as child")
    .innerJoin("costLedger as parent", (join) =>
      join
        .onRef("parent.id", "=", "child.appliesToCostLedgerId")
        .onRef("parent.companyId", "=", "child.companyId")
    )
    .select([
      "child.cost",
      "child.remainingQuantity",
      "parent.cost as parentCost",
      "parent.remainingQuantity as parentRemaining"
    ])
    .where("child.companyId", "=", preAdj.companyId)
    .where("child.adjustment", "=", true)
    .where("child.remainingQuantity", ">", 0)
    .execute();
  expect(
    openChildren.map((row) => ({
      cost: Number(row.cost),
      remainingQuantity: Number(row.remainingQuantity),
      parentCost: Number(row.parentCost),
      parentRemaining: Number(row.parentRemaining)
    }))
  ).toEqual([
    { cost: 10, remainingQuantity: 5, parentCost: 40, parentRemaining: 5 }
  ]);

  await shipFiveParts(preAdj);
  expect(await glBalance(preAdj, "cogs")).toBe(50);
  expect(await glBalance(preAdj, "inventory")).toBe(60);
  expect(
    await inventoryValuationForItem(db, preAdj.companyId, preAdj.partId)
  ).toBe(60);

  // 2. Post-cutover Purchase Invoice (+$5 variance on pre-cutover 5 @ $8 receipt)
  //    posted AFTER activation attaches directly to the preserved opening layer.
  const postAdj = await createUnbookedCompany(db);
  const postPoLine1 = await receiveFiveParts(postAdj, {
    id: "po-1",
    unitPrice: 8
  });
  await receiveFiveParts(postAdj, { id: "po-2", unitPrice: 12 });
  await moveBeforeCutover(postAdj);

  unwrap(
    await prepareAndActivate(postAdj, {
      preservePreCutoverLayers: true,
      inventoryDebit: 100,
      grniCredit: 100,
      expectedInventoryTotal: 100
    })
  );

  await postPurchaseInvoiceForOrderLine(postAdj, {
    id: "pinv-post",
    purchaseOrderId: `${postAdj.prefix}-po-1`,
    purchaseOrderLineId: postPoLine1,
    quantity: 5,
    unitPrice: 9
  });
  expect(await glBalance(postAdj, "inventory")).toBe(105);

  await shipFiveParts(postAdj);
  expect(await glBalance(postAdj, "cogs")).toBe(45);
  expect(await glBalance(postAdj, "inventory")).toBe(60);
  expect(
    await inventoryValuationForItem(db, postAdj.companyId, postAdj.partId)
  ).toBe(60);

  // 3. Post-cutover Purchase Invoice (+$5 variance on pre-cutover 5 @ $8 receipt)
  //    AND post-cutover shipment posted on >= D BEFORE activation: activation must
  //    re-point the post-cutover child onto the new preserved opening layer and
  //    replay once -> opening $100 + invoice write-up $5 - COGS $45 = $60!
  const midAdj = await createUnbookedCompany(db);
  const midPoLine1 = await receiveFiveParts(midAdj, {
    id: "po-1",
    unitPrice: 8
  });
  await receiveFiveParts(midAdj, { id: "po-2", unitPrice: 12 });
  await moveBeforeCutover(midAdj);

  await postPurchaseInvoiceForOrderLine(midAdj, {
    id: "pinv-mid",
    purchaseOrderId: `${midAdj.prefix}-po-1`,
    purchaseOrderLineId: midPoLine1,
    quantity: 5,
    unitPrice: 9
  });
  await shipFiveParts(midAdj);

  unwrap(
    await prepareAndActivate(midAdj, {
      preservePreCutoverLayers: true,
      inventoryDebit: 100,
      grniCredit: 100,
      expectedInventoryTotal: 100
    })
  );
  expect(await glBalance(midAdj, "cogs")).toBe(45);
  expect(await glBalance(midAdj, "inventory")).toBe(60);
  expect(
    await inventoryValuationForItem(db, midAdj.companyId, midAdj.partId)
  ).toBe(60);
});

test("M2 excludes pre-cutover voided receipts cleanly in preserve mode", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  await receiveFiveParts(f, { id: "po-1", unitPrice: 8 });
  const voidedLine = await receiveFiveParts(f, { id: "po-2", unitPrice: 12 });
  await moveBeforeCutover(f);

  const { receiptId } = await db
    .selectFrom("receiptLine")
    .select("receiptId")
    .where("companyId", "=", f.companyId)
    .where("lineId", "=", voidedLine)
    .executeTakeFirstOrThrow();
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-receipt",
      { type: "void", receiptId },
      postReceipt
    )
  );
  await moveBeforeCutover(f);

  const valuation = await getCutoverInventoryValuation(db, {
    companyId: f.companyId,
    cutoverDate: f.cutoverDate
  });
  expect(valuation.total).toBe(40);

  unwrap(
    await prepareAndActivate(f, {
      preservePreCutoverLayers: true,
      inventoryDebit: 40,
      grniCredit: 40,
      expectedInventoryTotal: 40
    })
  );

  await shipFiveParts(f);
  expect(await glBalance(f, "cogs")).toBe(40);
  expect(await glBalance(f, "inventory")).toBe(0);
  expect(await openLayersValue(f)).toBe(0);
});

test("M2 replays preexisting post-cutover (>= D) shipments once without double-consumption and preserves project stripes", async ({
  db
}) => {
  // 1. Preexisting post-cutover shipment (>= D) posted BEFORE activation:
  //    must derive < D layers ($40 + $60 = $100), never live remainingQuantity,
  //    and replay the >= D shipment exactly once -> COGS $40, inventory $60, 0 recost journals.
  const f = await createUnbookedCompany(db);
  await receiveFiveParts(f, { id: "old", unitPrice: 8 });
  await receiveFiveParts(f, { id: "new", unitPrice: 12 });
  await moveBeforeCutover(f);

  // Ship 5 on today (>= cutoverDate) BEFORE enabling accounting.
  await shipFiveParts(f);
  // Confirm live remainingQuantity on the $8 layer is ALREADY 0 before activation!
  const liveBeforeEnable = await db
    .selectFrom("costLedger")
    .select(["cost", "remainingQuantity"])
    .where("companyId", "=", f.companyId)
    .where("itemId", "=", f.partId)
    .where("quantity", ">", 0)
    .orderBy("createdAt")
    .execute();
  expect(
    liveBeforeEnable.map((row) => [
      Number(row.cost),
      Number(row.remainingQuantity)
    ])
  ).toEqual([
    [40, 0],
    [60, 5]
  ]);

  unwrap(
    await prepareAndActivate(f, {
      preservePreCutoverLayers: true,
      inventoryDebit: 100,
      grniCredit: 100,
      expectedInventoryTotal: 100
    })
  );

  // Zero Cutover recost journals needed because post-cutover shipment already
  // relieved the exact preserved $40 tier.
  const recostJournals = await db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", f.companyId)
    .where("description", "=", "Cutover recost")
    .execute();
  expect(recostJournals).toEqual([]);
  expect(await glBalance(f, "cogs")).toBe(40);
  expect(await glBalance(f, "inventory")).toBe(60);
  expect(await openLayersValue(f)).toBe(60);
  expect(await inventoryValuationForItem(db, f.companyId, f.partId)).toBe(60);

  // Shipping the remaining 5 units relieves the preserved $60 tier cleanly to $0.
  await shipPartsQuantity(f, { key: "rest", quantity: 5 });
  expect(await glBalance(f, "cogs")).toBe(100);
  expect(await glBalance(f, "inventory")).toBe(0);
  expect(await openLayersValue(f)).toBe(0);

  // 2. Project stripe preservation: 3 units moved from $8 tier to project stripe
  //    before cutover keep exact $24 on the project stripe and $16 + $60 on common.
  const striped = await createUnbookedCompany(db);
  await receiveFiveParts(striped, { id: "old", unitPrice: 8 });
  await receiveFiveParts(striped, { id: "new", unitPrice: 12 });
  const project = await db
    .insertInto("project")
    .values({
      name: "Preserved Stripe",
      companyId: striped.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await seedBatch(striped, async (trx) => {
    const transfer = await trx
      .insertInto("projectStockTransfer")
      .values({
        projectStockTransferId: `${striped.prefix}-PST-1`,
        type: "Transfer",
        status: "Posted",
        fromProjectId: null,
        toProjectId: project.id,
        locationId: striped.locationId,
        reason: "Stripe pre-cutover",
        companyId: striped.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("itemLedger")
      .values([
        buildItemLedgerRow({
          postingDate: striped.today,
          entryType: "Transfer",
          documentType: "Project Transfer",
          documentId: transfer.id,
          itemId: striped.partId,
          locationId: striped.locationId,
          storageUnitId: null,
          trackedEntityId: null,
          quantity: -3,
          companyId: striped.companyId,
          createdBy: USER
        }),
        buildItemLedgerRow({
          postingDate: striped.today,
          entryType: "Transfer",
          documentType: "Project Transfer",
          documentId: transfer.id,
          itemId: striped.partId,
          locationId: striped.locationId,
          storageUnitId: null,
          trackedEntityId: null,
          projectId: project.id,
          quantity: 3,
          companyId: striped.companyId,
          createdBy: USER
        })
      ])
      .execute();
    await trx
      .insertInto("costLedger")
      .values([
        buildCostLedgerRow({
          entryType: "Transfer",
          documentType: "Project Transfer",
          documentId: transfer.id,
          itemId: striped.partId,
          postingDate: striped.today,
          trackedEntityId: null,
          quantity: -3,
          cost: -24,
          companyId: striped.companyId
        }),
        buildCostLedgerRow({
          entryType: "Transfer",
          documentType: "Project Transfer",
          documentId: transfer.id,
          itemId: striped.partId,
          postingDate: striped.today,
          trackedEntityId: null,
          projectId: project.id,
          quantity: 3,
          cost: 24,
          companyId: striped.companyId
        })
      ])
      .execute();
  });
  await moveBeforeCutover(striped);

  unwrap(
    await prepareAndActivate(striped, {
      preservePreCutoverLayers: true,
      inventoryDebit: 100,
      grniCredit: 100,
      expectedInventoryTotal: 100
    })
  );

  const stripeLayers = await db
    .selectFrom("costLedger")
    .select(["projectId", "quantity", "cost", "remainingQuantity"])
    .where("companyId", "=", striped.companyId)
    .where("itemId", "=", striped.partId)
    .where("remainingQuantity", ">", 0)
    .orderBy(sql`"projectId" IS NULL`)
    .orderBy("postingDate")
    .orderBy("createdAt")
    .execute();
  expect(
    stripeLayers.map((row) => ({
      projectId: row.projectId,
      quantity: Number(row.quantity),
      cost: Number(row.cost),
      remainingQuantity: Number(row.remainingQuantity)
    }))
  ).toEqual([
    { projectId: project.id, quantity: 3, cost: 24, remainingQuantity: 3 },
    { projectId: null, quantity: 2, cost: 16, remainingQuantity: 2 },
    { projectId: null, quantity: 5, cost: 60, remainingQuantity: 5 }
  ]);
});

test("M2 refuses contradictory item cost overrides, negative location stock, and stale expected inventory totals under lock", async ({
  db
}) => {
  // 1. Manual accountingCutoverItemCost override conflicts with preservePreCutoverLayers: true.
  const f = await createUnbookedCompany(db);
  await receiveFiveParts(f, { id: "old", unitPrice: 8 });
  await receiveFiveParts(f, { id: "new", unitPrice: 12 });
  await moveBeforeCutover(f);

  expect(
    await setCutoverItemCost(db, {
      companyId: f.companyId,
      userId: USER,
      itemId: f.partId,
      unitCost: 7
    })
  ).toBeNull();

  const overrideRefused = await prepareAndActivate(f, {
    preservePreCutoverLayers: true,
    inventoryDebit: 70,
    grniCredit: 100,
    retainedEarningsCredit: -30
  });
  expect(overrideRefused.error?.message).toMatch(/override/i);
  expect(
    (
      await db
        .selectFrom("companySettings")
        .select("accountingCutoverDate")
        .where("id", "=", f.companyId)
        .executeTakeFirstOrThrow()
    ).accountingCutoverDate
  ).toBeNull();

  // Clear the override -> stale expectedInventoryTotal must still be refused under lock!
  expect(
    await setCutoverItemCost(db, {
      companyId: f.companyId,
      userId: USER,
      itemId: f.partId,
      unitCost: null
    })
  ).toBeNull();

  const staleTotalRefused = await prepareAndActivate(f, {
    preservePreCutoverLayers: true,
    inventoryDebit: 100,
    grniCredit: 100,
    expectedInventoryTotal: 70
  });
  expect(staleTotalRefused.error?.message).toMatch(
    /Inventory valuation changed before activation.*preservePreCutoverLayers=true/i
  );

  // Stale expectedInventoryTotal via enableAccountingCutover service function is also refused.
  const staleOp = await enableAccountingCutover(
    systemServiceOf(f.ctx, f.groupId),
    {
      cutoverDate: f.cutoverDate,
      confirmation: f.companyName,
      preservePreCutoverLayers: true,
      expectedInventoryTotal: 99
    }
  );
  expect(staleOp.isErr()).toBe(true);

  // Matching expectedInventoryTotal & expectedInventoryByAccount via enableAccountingCutover succeeds!
  const matchedOp = await enableAccountingCutover(
    systemServiceOf(f.ctx, f.groupId),
    {
      cutoverDate: f.cutoverDate,
      confirmation: f.companyName,
      preservePreCutoverLayers: true,
      expectedInventoryTotal: 100,
      expectedInventoryByAccount: { [f.account("inventory")]: 100 }
    }
  );
  expect(matchedOp.isOk()).toBe(true);

  await shipFiveParts(f);
  expect(await glBalance(f, "cogs")).toBe(40);
  expect(await glBalance(f, "inventory")).toBe(60);

  // 2. Physical locations netting +15 and -5 to +10 must be refused independently.
  const badLoc = await createUnbookedCompany(db);
  const secondLocationId = `${badLoc.prefix}-loc-2`;
  await receiveFiveParts(badLoc, { id: "old", unitPrice: 8 });
  await receiveFiveParts(badLoc, { id: "new", unitPrice: 12 });
  await seedBatch(badLoc, async (trx) => {
    await trx
      .insertInto("location")
      .values({
        ...locationOf(badLoc, secondLocationId),
        name: "Secondary Warehouse"
      })
      .execute();
    await trx
      .insertInto("itemLedger")
      .values([
        buildItemLedgerRow({
          postingDate: badLoc.today,
          entryType: "Positive Adjmt.",
          documentType: null,
          documentId: null,
          itemId: badLoc.partId,
          locationId: badLoc.locationId,
          storageUnitId: null,
          trackedEntityId: null,
          quantity: 5,
          companyId: badLoc.companyId,
          createdBy: USER
        }),
        buildItemLedgerRow({
          postingDate: badLoc.today,
          entryType: "Negative Adjmt.",
          documentType: null,
          documentId: null,
          itemId: badLoc.partId,
          locationId: secondLocationId,
          storageUnitId: null,
          trackedEntityId: null,
          quantity: -5,
          companyId: badLoc.companyId,
          createdBy: USER
        })
      ])
      .execute();
  });
  await moveBeforeCutover(badLoc);

  const negativeLocRefused = await prepareAndActivate(badLoc, {
    preservePreCutoverLayers: true,
    inventoryDebit: 100,
    grniCredit: 100
  });
  expect(negativeLocRefused.error?.message).toMatch(/negative on-hand stock/i);
  expect(
    (
      await db
        .selectFrom("companySettings")
        .select("accountingCutoverDate")
        .where("id", "=", badLoc.companyId)
        .executeTakeFirstOrThrow()
    ).accountingCutoverDate
  ).toBeNull();
});

// ---------------------------------------------------------------------------
// M3 (Task 9): Reproducible historical valuation across methods, dates,
// timezones, invoice adjustments, multi-site, zero-qty GL, >1000 rows & reopen
// ---------------------------------------------------------------------------

/** Runs `action` and moves everything it posted on `fromDate` to `targetDate`. */
async function postedOnDate<T>(
  f: { db: Db; companyId: string; today: string },
  targetDate: string,
  action: () => Promise<T>,
  fromDate = f.today
): Promise<T> {
  const result = await action();
  await withoutTriggers(f.db, async (trx) => {
    const period = await trx
      .selectFrom("accountingPeriod")
      .select("id")
      .where("companyId", "=", f.companyId)
      .where("startDate", "<=", targetDate)
      .where("endDate", ">=", targetDate)
      .executeTakeFirst();

    for (const table of [
      "itemLedger",
      "costLedger",
      "receipt",
      "shipment",
      "purchaseInvoice"
    ] as const) {
      await trx
        .updateTable(table)
        .set({ postingDate: targetDate })
        .where("companyId", "=", f.companyId)
        .where("postingDate", "=", fromDate)
        .execute();
    }
    await trx
      .updateTable("journal")
      .set({
        postingDate: targetDate,
        ...(period ? { accountingPeriodId: period.id } : {})
      })
      .where("companyId", "=", f.companyId)
      .where("postingDate", "=", fromDate)
      .execute();
  });
  return result;
}

/** Receives `quantity` of `itemId` at `locationId` on a new PO and returns the PO line id. */
async function partsOrder(
  f: UnbookedCompany,
  {
    id,
    itemId = f.partId,
    locationId = f.locationId,
    quantity,
    unitPrice
  }: {
    id: string;
    itemId?: string;
    locationId?: string;
    quantity: number;
    unitPrice: number;
  }
): Promise<{
  purchaseOrderId: string;
  purchaseOrderLineId: string;
  locationId: string;
}> {
  const purchaseOrderId = `${f.prefix}-${id}`;
  const line = await seedBatch(f, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: f.supplierId, companyId: f.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseOrder")
      .values({
        id: purchaseOrderId,
        purchaseOrderId: id.toUpperCase(),
        supplierId: f.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "To Receive and Invoice",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseOrderDelivery")
      .values({
        id: purchaseOrderId,
        locationId,
        companyId: f.companyId
      })
      .execute();
    return trx
      .insertInto("purchaseOrderLine")
      .values({
        purchaseOrderId,
        purchaseOrderLineType: "Part",
        itemId,
        purchaseQuantity: quantity,
        supplierUnitPrice: unitPrice,
        exchangeRate: 1,
        conversionFactor: 1,
        inventoryUnitOfMeasureCode: "EA",
        locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
  });
  return { purchaseOrderId, purchaseOrderLineId: line.id, locationId };
}

async function receivePartsAt(
  f: UnbookedCompany,
  options: Parameters<typeof partsOrder>[1]
) {
  const { purchaseOrderId, purchaseOrderLineId, locationId } = await partsOrder(
    f,
    options
  );
  const receipt = unwrap(
    await invokeCreate(handlesOf(f.ctx), {
      type: "receiptFromPurchaseOrder",
      purchaseOrderId,
      locationId
    })
  );
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-receipt",
      { type: "post", receiptId: receipt.id },
      postReceipt
    )
  );
  return { purchaseOrderId, purchaseOrderLineId, receiptId: receipt.id };
}

/** Activates an unbooked company cleanly at `cutoverDate` (with empty opening)
 *  and ensures open monthly accounting periods exist from `cutoverDate` through
 *  the month before today. */
async function activateCleanAt(
  f: UnbookedCompany,
  cutoverDate: string,
  today = f.today
) {
  await f.db
    .updateTable("accountDefault")
    .set({ scrapAccount: f.account("scrap") })
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  const enabled = await invokePosting(
    handlesOf(f.ctx),
    "activate-accounting",
    {
      companyId: f.companyId,
      cutoverDate,
      confirmation: f.companyName
    },
    activateAccounting
  );
  expect(enabled.error).toBeFalsy();

  const existing = await f.db
    .selectFrom("accountingPeriod")
    .select("startDate")
    .where("companyId", "=", f.companyId)
    .execute();
  const existingStarts = new Set(existing.map((row) => String(row.startDate)));
  const currentMonthStart = parseDate(today).set({ day: 1 });
  let cursor = parseDate(cutoverDate).set({ day: 1 });
  const missing: {
    id: string;
    startDate: string;
    endDate: string;
    fiscalYear: number;
    periodNumber: number;
    status: "Active";
    closeStatus: "Open";
    companyId: string;
    createdBy: string;
  }[] = [];
  while (cursor.compare(currentMonthStart) < 0) {
    const startDate = cursor.toString();
    const endDate = cursor.add({ months: 1 }).subtract({ days: 1 }).toString();
    if (!existingStarts.has(startDate)) {
      missing.push({
        id: `${f.prefix}-ap-${startDate}`,
        startDate,
        endDate,
        fiscalYear: cursor.year,
        periodNumber: cursor.month,
        status: "Active",
        closeStatus: "Open",
        companyId: f.companyId,
        createdBy: USER
      });
    }
    cursor = cursor.add({ months: 1 });
  }
  if (missing.length > 0) {
    await seedBatch(f, (trx) =>
      trx.insertInto("accountingPeriod").values(missing).execute()
    );
  }
}

/** Two whole calendar months before company today (always within the 3-period cutover window). */
function historicalMonthsFor(today: string) {
  const firstOfThisMonth = parseDate(today).set({ day: 1 });
  const p1Start = firstOfThisMonth.subtract({ months: 2 });
  const p2Start = firstOfThisMonth.subtract({ months: 1 });
  return {
    beforeCutover: p1Start.subtract({ days: 1 }).toString(),
    p1Start: p1Start.toString(),
    p1Early: p1Start.set({ day: 5 }).toString(),
    p1Mid: p1Start.set({ day: 12 }).toString(),
    p1Late: p1Start.set({ day: 20 }).toString(),
    p1End: p2Start.subtract({ days: 1 }).toString(),
    p2Start: p2Start.toString(),
    p2Day5: p2Start.set({ day: 5 }).toString(),
    p2Day10: p2Start.set({ day: 10 }).toString(),
    p2End: firstOfThisMonth.subtract({ days: 1 }).toString()
  };
}

async function valuationSumAsOf(
  db: Db,
  companyId: string,
  asOfDate: string | null,
  locationId: string | null = null
) {
  const { rows } = await sql<{
    qty: string | number;
    total: string | number;
  }>`
    SELECT
      COALESCE(SUM("quantityOnHand"), 0) AS qty,
      COALESCE(SUM("totalValue"), 0) AS total
    FROM get_inventory_valuation(${companyId}, ${asOfDate}::date, ${locationId})
  `.execute(db);
  return {
    qty: round(Number(rows[0]?.qty ?? 0)),
    total: round(Number(rows[0]?.total ?? 0))
  };
}

async function tieOutByAccount(
  db: Db,
  companyId: string,
  asOfDate: string | null
) {
  const { rows } = await sql<{
    accountKind: string;
    accountId: string;
    subledgerValue: string | number;
    glBalance: string | number;
    variance: string | number;
  }>`
    SELECT
      "accountKind",
      "accountId",
      "subledgerValue",
      "glBalance",
      "variance"
    FROM get_inventory_tie_out(${companyId}, ${asOfDate}::date)
  `.execute(db);
  return new Map(
    rows.map((row) => [
      row.accountKind,
      {
        accountId: row.accountId,
        subledgerValue: round(Number(row.subledgerValue)),
        glBalance: round(Number(row.glBalance)),
        variance: round(Number(row.variance))
      }
    ])
  );
}

async function importOpeningReceipt(
  f: UnbookedCompany,
  ctx: ReturnType<typeof operationContext>
) {
  const postingDate = parseDate(f.cutoverDate)
    .subtract({ days: 30 })
    .toString();
  const source = {
    sourceSystem: "sage50",
    sourceCompanyId: f.prefix,
    snapshotId: "opening",
    cutoverDate: f.cutoverDate
  };
  const rows = [
    {
      externalId: "receipt",
      purchaseOrderNumber: `${f.prefix}-opening-order`,
      receiptNumber: `${f.prefix}-opening-receipt`,
      supplierId: f.supplierId,
      locationId: f.locationId,
      receiptDate: postingDate,
      createInventoryLayers: true,
      lines: [
        {
          itemId: f.partId,
          orderQuantity: 10,
          receivedQuantity: 10,
          unitCost: 12
        }
      ]
    }
  ];
  const preview = unwrap(
    await importOpeningPurchaseReceipts(ctx, { ...source, rows, dryRun: true })
  );
  if (preview.status !== "preview" || !preview.confirmationToken)
    throw new Error("Opening purchase receipt preview failed");
  const result = unwrap(
    await importOpeningPurchaseReceipts(ctx, {
      ...source,
      rows,
      dryRun: false,
      confirmationToken: preview.confirmationToken
    })
  );
  expect(result.status).toBe("applied");
  return { postingDate, source };
}

test("opening layers stay visible after a snapshot of a receipt dated 30 days before cutover", async ({
  db,
  client
}) => {
  const f = await createUnbookedCompany(db);
  const ctx = operationContext(f, client, USER);
  const { postingDate, source } = await importOpeningReceipt(f, ctx);
  // The first receipt has aged into the snapshot before we import the next layer.
  await seedBatch(f, (trx) =>
    trx
      .updateTable("itemLedger")
      .set({ createdAt: `${postingDate}T12:00:00Z` })
      .where("companyId", "=", f.companyId)
      .execute()
  );
  await sql`REFRESH MATERIALIZED VIEW CONCURRENTLY "itemLedgerSnapshot"`.execute(
    db
  );
  const rows = [
    {
      externalId: "another-layer",
      itemId: f.partId,
      locationId: f.locationId,
      postingDate,
      quantity: 5,
      unitCost: 8
    }
  ];
  const preview = unwrap(
    await importOpeningLayers(ctx, { ...source, rows, dryRun: true })
  );
  if (preview.status !== "preview" || !preview.confirmationToken)
    throw new Error("Opening inventory preview failed");
  const result = unwrap(
    await importOpeningLayers(ctx, {
      ...source,
      rows,
      dryRun: false,
      confirmationToken: preview.confirmationToken
    })
  );
  expect(result.status).toBe("applied");
  expect(await valuationSumAsOf(db, f.companyId, postingDate)).toEqual({
    qty: 15,
    total: 160
  });
  expect(await valuationSumAsOf(db, f.companyId, null)).toEqual({
    qty: 15,
    total: 160
  });
});

test.for([
  { method: "Average", total: 120 },
  { method: "Standard", total: 100 }
] as const)(
  "an opening purchase receipt carries the same $method cost on its posting date and today",
  async ({ method, total }, { db, client }) => {
    const f = await createUnbookedCompany(db);
    await db
      .updateTable("itemCost")
      .set({ costingMethod: method, unitCost: 0, standardCost: 10 })
      .where("companyId", "=", f.companyId)
      .where("itemId", "=", f.partId)
      .executeTakeFirstOrThrow();
    await db
      .updateTable("accountDefault")
      .set({ purchaseVarianceAccount: f.account("cogs") })
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    // 10 units cost $120 at the supplier's price, $100 at standard.
    const { postingDate } = await importOpeningReceipt(
      f,
      operationContext(f, client, USER)
    );
    expect(await valuationSumAsOf(db, f.companyId, null)).toEqual({
      qty: 10,
      total
    });
    expect(await valuationSumAsOf(db, f.companyId, postingDate)).toEqual({
      qty: 10,
      total
    });
    if (method === "Standard") {
      await db
        .updateTable("itemCost")
        .set({ standardCost: 14 })
        .where("companyId", "=", f.companyId)
        .where("itemId", "=", f.partId)
        .execute();
      expect(await valuationSumAsOf(db, f.companyId, postingDate)).toEqual({
        qty: 10,
        total
      });
    }
    const journal = await db
      .selectFrom("journalLine")
      .select((eb) => ["accountId", eb.fn.sum<number>("amount").as("amount")])
      .where("companyId", "=", f.companyId)
      .where("documentType", "=", "Receipt")
      .groupBy("accountId")
      .execute();
    expect(
      Object.fromEntries(
        journal.map((row) => [row.accountId, Number(row.amount)])
      )
    ).toEqual({
      [f.account("inventory")]: total,
      [f.account("grni")]: 120,
      ...(method === "Standard" ? { [f.account("cogs")]: 20 } : {})
    });
  }
);

async function setPurchaseStandard(f: UnbookedCompany, standardCost: number) {
  await f.db
    .updateTable("itemCost")
    .set({ costingMethod: "Standard", standardCost, unitCost: 0 })
    .where("companyId", "=", f.companyId)
    .where("itemId", "=", f.partId)
    .execute();
  await f.db
    .updateTable("accountDefault")
    .set({ purchaseVarianceAccount: f.account("travel") })
    .where("companyId", "=", f.companyId)
    .execute();
}

test.for([10, 0])(
  "a Standard purchase and return at $%s clear stock, GRNI and variance",
  async (standardCost, { db, client }) => {
    const f = await createUnbookedCompany(db);
    await setPurchaseStandard(f, standardCost);
    await activateCleanAt(f, f.cutoverDate);
    const { purchaseOrderId, purchaseOrderLineId, locationId } =
      await partsOrder(f, {
        id: "po",
        quantity: 10,
        unitPrice: 12
      });
    const ctx = operationContext(f, client, USER);
    async function postQuantity(quantity: number) {
      const receipt = unwrap(
        await invokeCreate(handlesOf(f.ctx), {
          type: "receiptFromPurchaseOrder",
          purchaseOrderId,
          locationId
        })
      );
      const line = await db
        .selectFrom("receiptLine")
        .select("id")
        .where("companyId", "=", f.companyId)
        .where("receiptId", "=", receipt.id)
        .where("lineId", "=", purchaseOrderLineId)
        .executeTakeFirstOrThrow();
      unwrap(
        await updateReceiptLines(ctx, {
          ids: [line.id],
          field: "receivedQuantity",
          value: String(quantity)
        })
      );
      unwrap(await postReceiptOperation(ctx, { receiptId: receipt.id }));
    }
    const balances = async () => ({
      inventory: await glBalance(f, "inventory"),
      grni: await glBalance(f, "grni"),
      variance: await glBalance(f, "travel")
    });
    await postQuantity(5);
    expect(await balances()).toEqual({
      inventory: 5 * standardCost,
      grni: 60,
      variance: 60 - 5 * standardCost
    });
    await postQuantity(-5);
    expect(await balances()).toEqual({ inventory: 0, grni: 0, variance: 0 });
    const returned = await db
      .selectFrom("costLedger")
      .select(["cost", "nominalCost", "receiptStandardCost"])
      .where("companyId", "=", f.companyId)
      .where("documentType", "=", "Purchase Receipt")
      .where("itemId", "=", f.partId)
      .where("quantity", "=", -5)
      .executeTakeFirstOrThrow();
    expect(returned.receiptStandardCost).toBe(standardCost);
    expect(returned.cost).toBe(standardCost === 0 ? 0 : -5 * standardCost);
    expect(returned.nominalCost).toBe(-60);
  }
);

test.for([true, false])(
  "a legacy supplier price cannot establish a historical standard (opening %s)",
  async (opening, { db }) => {
    const f = await createUnbookedCompany(db);
    const dates = historicalMonthsFor(f.today);
    await setPurchaseStandard(f, 10);
    if (opening) {
      await postedOnDate(f, dates.beforeCutover, () =>
        receiveFiveParts(f, { id: "opening", unitPrice: 10 })
      );
      unwrap(
        await prepareAndActivate(
          { ...f, cutoverDate: dates.p1Start },
          {
            inventoryDebit: 50,
            grniCredit: 50
          }
        )
      );
    } else {
      await activateCleanAt(f, dates.p1Start);
    }
    const { receiptId } = await postedOnDate(f, dates.p1Early, () =>
      receivePartsAt(f, { id: "legacy", quantity: 5, unitPrice: 12 })
    );
    // Old receipts stored the supplier price in both columns and had no variance pair.
    await withoutTriggers(db, async (trx) => {
      await trx
        .updateTable("costLedger")
        .set({ cost: 60, receiptStandardCost: null })
        .where("companyId", "=", f.companyId)
        .where("documentType", "=", "Purchase Receipt")
        .where("documentId", "=", receiptId)
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .deleteFrom("journalLine")
        .where("companyId", "=", f.companyId)
        .where("documentId", "=", receiptId)
        .where("documentType", "=", "Receipt")
        .where("documentLineReference", "is", null)
        .where("quantity", "=", 0)
        .execute();
    });
    const eligibility = await getInventoryReconciliationEligibility(
      db,
      f.companyId,
      dates.p1Early
    );
    if (opening) {
      expect(await valuationSumAsOf(db, f.companyId, dates.p1Early)).toEqual({
        qty: 10,
        total: 100
      });
      expect(eligibility.allowed).toBe(true);
    } else {
      expect(eligibility).toMatchObject({
        allowed: false,
        code: "HISTORICAL_VALUATION_UNVERIFIED"
      });
    }
  }
);

test.for([10, 12])(
  "native Standard receipts at $%s carry the effective standard and clear actual GRNI",
  async (unitPrice, { db }) => {
    const f = await createUnbookedCompany(db);
    const dates = historicalMonthsFor(f.today);
    await setPurchaseStandard(f, 10);
    await activateCleanAt(f, dates.p1Start);
    const purchaseOrderLineId = await postedOnDate(f, dates.p1Early, () =>
      receiveFiveParts(f, { id: "po", unitPrice })
    );
    expect(await valuationSumAsOf(db, f.companyId, null)).toEqual({
      qty: 5,
      total: 50
    });
    expect(await valuationSumAsOf(db, f.companyId, dates.p1End)).toEqual({
      qty: 5,
      total: 50
    });
    expect(await glBalance(f, "inventory")).toBe(50);
    expect(await glBalance(f, "grni")).toBe(5 * unitPrice);
    expect(await glBalance(f, "travel")).toBe(5 * unitPrice - 50);
    await postPurchaseInvoiceForOrderLine(f, {
      id: "bill",
      purchaseOrderId: `${f.prefix}-po`,
      purchaseOrderLineId,
      quantity: 5,
      unitPrice
    });
    expect(await glBalance(f, "grni")).toBe(0);
    expect(await glBalance(f, "travel")).toBe(5 * unitPrice - 50);
    await db
      .updateTable("itemCost")
      .set({ standardCost: 13 })
      .where("companyId", "=", f.companyId)
      .where("itemId", "=", f.partId)
      .execute();
    expect(await valuationSumAsOf(db, f.companyId, null)).toEqual({
      qty: 5,
      total: 65
    });
    expect(await valuationSumAsOf(db, f.companyId, dates.p1End)).toEqual({
      qty: 5,
      total: 50
    });
    expect(
      (
        await getInventoryReconciliationEligibility(
          db,
          f.companyId,
          dates.p1End
        )
      ).allowed
    ).toBe(true);
  }
);

test("M3 preserve-mode FIFO historical valuation reproduces every tier date across cutover, relief, and replacement", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  const dates = historicalMonthsFor(f.today);

  await receiveFiveParts(f, { id: "tier-1", unitPrice: 8 });
  await receiveFiveParts(f, { id: "tier-2", unitPrice: 12 });
  await moveLedgerAndReceiptsToDate(db, f.companyId, dates.beforeCutover);

  await db
    .updateTable("accountDefault")
    .set({ scrapAccount: f.account("scrap") })
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  await saveOpeningTrialBalance(db, {
    companyId: f.companyId,
    cutoverDate: dates.p1Start,
    userId: USER,
    lines: [
      { accountId: f.account("inventory"), debit: 100, credit: 0 },
      { accountId: f.account("grni"), debit: 0, credit: 100 }
    ]
  });
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "activate-accounting",
      {
        companyId: f.companyId,
        cutoverDate: dates.p1Start,
        confirmation: f.companyName,
        preservePreCutoverLayers: true,
        expectedInventoryTotal: 100
      },
      activateAccounting
    )
  );

  // On p1Early: ship 5 units -> relieves preserved $8 tier ($40 COGS, $60 left).
  await postedOnDate(f, dates.p1Early, () =>
    shipPartsQuantity(f, { key: "preserve-ship-1", quantity: 5 })
  );
  // On today: ship remaining 5 ($60 COGS) and restock 5 @ $20 ($100).
  await shipPartsQuantity(f, { key: "preserve-ship-2", quantity: 5 });
  await receiveFiveParts(f, { id: "replace", unitPrice: 20 });

  // Pre-cutover date: original $40 + $60 = $100 (never double-counted with preserved copies).
  expect(await valuationSumAsOf(db, f.companyId, dates.beforeCutover)).toEqual({
    qty: 10,
    total: 100
  });

  // Cutover date: preserved opening $40 + $60 = $100, GL = $100, variance = $0.
  expect(await valuationSumAsOf(db, f.companyId, dates.p1Start)).toEqual({
    qty: 10,
    total: 100
  });
  expect(
    (await tieOutByAccount(db, f.companyId, dates.p1Start)).get("rawMaterials")
  ).toMatchObject({ subledgerValue: 100, glBalance: 100, variance: 0 });

  // After first FIFO relief: $60 remaining, GL = $60, variance = $0.
  expect(await valuationSumAsOf(db, f.companyId, dates.p1Early)).toEqual({
    qty: 5,
    total: 60
  });
  expect(
    (await tieOutByAccount(db, f.companyId, dates.p1Early)).get("rawMaterials")
  ).toMatchObject({ subledgerValue: 60, glBalance: 60, variance: 0 });

  // Today: replacement stock $100, GL = $100, variance = $0.
  expect(await valuationSumAsOf(db, f.companyId, f.today)).toEqual({
    qty: 5,
    total: 100
  });
  expect(
    (await tieOutByAccount(db, f.companyId, f.today)).get("rawMaterials")
  ).toMatchObject({ subledgerValue: 100, glBalance: 100, variance: 0 });
});

test("M3 period boundaries respect each company's timezone (Pacific/Kiritimati and America/Chicago)", async ({
  db
}) => {
  for (const timezone of ["Pacific/Kiritimati", "America/Chicago"] as const) {
    const f = await createUnbookedCompany(db);
    await db
      .updateTable("company")
      .set({ timezone })
      .where("id", "=", f.companyId)
      .execute();

    const zoneToday = datetime.today(timezone).toString();
    const dates = historicalMonthsFor(zoneToday);
    const dayBeforeToday = parseDate(zoneToday)
      .subtract({ days: 1 })
      .toString();
    await activateCleanAt(f, dates.p1Start, zoneToday);

    // Postings on p1End (last day of period 1), p2Start (first day of period 2),
    // dayBeforeToday, and zoneToday.
    await postedOnDate(
      f,
      dates.p1End,
      () => receivePartsAt(f, { id: "p1", quantity: 5, unitPrice: 10 }),
      zoneToday
    );
    await postedOnDate(
      f,
      dates.p2Start,
      () => receivePartsAt(f, { id: "p2", quantity: 5, unitPrice: 20 }),
      zoneToday
    );
    await postedOnDate(
      f,
      dayBeforeToday,
      () => receivePartsAt(f, { id: "yday", quantity: 2, unitPrice: 25 }),
      zoneToday
    );
    await receivePartsAt(f, { id: "now", quantity: 3, unitPrice: 30 });

    // Strict inclusive period boundaries in company timezone:
    // p1End = 5 @ $10 = $50
    expect(await valuationSumAsOf(db, f.companyId, dates.p1End)).toEqual({
      qty: 5,
      total: 50
    });
    expect(
      (await tieOutByAccount(db, f.companyId, dates.p1End)).get("rawMaterials")
    ).toMatchObject({ subledgerValue: 50, glBalance: 50, variance: 0 });

    // p2Start = $50 + 5 @ $20 = $150
    expect(await valuationSumAsOf(db, f.companyId, dates.p2Start)).toEqual({
      qty: 10,
      total: 150
    });
    expect(
      (await tieOutByAccount(db, f.companyId, dates.p2Start)).get(
        "rawMaterials"
      )
    ).toMatchObject({ subledgerValue: 150, glBalance: 150, variance: 0 });

    // dayBeforeToday (strictly before company_today even when Kiritimati > UTC) = $200
    expect(await valuationSumAsOf(db, f.companyId, dayBeforeToday)).toEqual({
      qty: 12,
      total: 200
    });
    expect(
      (await tieOutByAccount(db, f.companyId, dayBeforeToday)).get(
        "rawMaterials"
      )
    ).toMatchObject({ subledgerValue: 200, glBalance: 200, variance: 0 });

    // Default as_of_date = NULL uses company_today(company_id) = $290, variance $0
    expect(await valuationSumAsOf(db, f.companyId, null)).toEqual({
      qty: 15,
      total: 290
    });
    expect(
      (await tieOutByAccount(db, f.companyId, null)).get("rawMaterials")
    ).toMatchObject({ subledgerValue: 290, glBalance: 290, variance: 0 });
  }
});

test("M3 historical invoice price adjustment appears only on and after the invoice posting date", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  const dates = historicalMonthsFor(f.today);
  await activateCleanAt(f, dates.p1Start);

  // Day 1 (p1Early): receive 5 @ $10 ($50).
  const received = await postedOnDate(f, dates.p1Early, () =>
    receivePartsAt(f, { id: "po-adj", quantity: 5, unitPrice: 10 })
  );

  // Day 2 (p1Late): Purchase Invoice posts at $12 -> child costLedger adjustment +$10 dated p1Late.
  await postedOnDate(f, dates.p1Late, () =>
    postPurchaseInvoiceForOrderLine(f, {
      id: "pinv-adj",
      purchaseOrderId: received.purchaseOrderId,
      purchaseOrderLineId: received.purchaseOrderLineId,
      quantity: 5,
      unitPrice: 12,
      postingDate: dates.p1Late
    })
  );

  // Today: ship all 5 units (-$60) and replace with 5 @ $25 ($125).
  await shipFiveParts(f);
  await receivePartsAt(f, { id: "po-after", quantity: 5, unitPrice: 25 });

  // As of p1Early (BEFORE invoice posting date): MUST stay $50, GL = $50, variance = $0.
  expect(await valuationSumAsOf(db, f.companyId, dates.p1Early)).toEqual({
    qty: 5,
    total: 50
  });
  expect(
    (await tieOutByAccount(db, f.companyId, dates.p1Early)).get("rawMaterials")
  ).toMatchObject({ subledgerValue: 50, glBalance: 50, variance: 0 });

  // As of p1Mid (still before invoice posting date): MUST stay $50, GL = $50, variance = $0.
  expect(await valuationSumAsOf(db, f.companyId, dates.p1Mid)).toEqual({
    qty: 5,
    total: 50
  });
  expect(
    (await tieOutByAccount(db, f.companyId, dates.p1Mid)).get("rawMaterials")
  ).toMatchObject({ subledgerValue: 50, glBalance: 50, variance: 0 });

  // As of p1Late (ON invoice posting date): child adjustment +$10 applies -> $60, GL = $60, variance = $0.
  expect(await valuationSumAsOf(db, f.companyId, dates.p1Late)).toEqual({
    qty: 5,
    total: 60
  });
  expect(
    (await tieOutByAccount(db, f.companyId, dates.p1Late)).get("rawMaterials")
  ).toMatchObject({ subledgerValue: 60, glBalance: 60, variance: 0 });

  // Today: $125, GL = $125, variance = $0.
  expect(await valuationSumAsOf(db, f.companyId, f.today)).toEqual({
    qty: 5,
    total: 125
  });
  expect(
    (await tieOutByAccount(db, f.companyId, f.today)).get("rawMaterials")
  ).toMatchObject({ subledgerValue: 125, glBalance: 125, variance: 0 });
});

async function receiveAndVoidPriceAdjustment(
  f: UnbookedCompany,
  {
    adjustmentDate,
    voidDate,
    receiveOnCutover = false,
    issued = 0,
    invoicePrice = 12
  }: {
    adjustmentDate?: string;
    voidDate?: string;
    receiveOnCutover?: boolean;
    issued?: number;
    invoicePrice?: number;
  } = {}
) {
  const dates = historicalMonthsFor(f.today);
  await f.db
    .updateTable("accountDefault")
    .set({ purchaseVarianceAccount: f.account("travel") })
    .where("companyId", "=", f.companyId)
    .execute();
  const receipt = await postedOnDate(
    f,
    receiveOnCutover ? f.cutoverDate : dates.p1Early,
    () => receivePartsAt(f, { id: "received", quantity: 5, unitPrice: 10 })
  );
  const invoiceId = await postedOnDate(f, adjustmentDate ?? dates.p1Late, () =>
    postPurchaseInvoiceForOrderLine(f, {
      id: "invoiced",
      purchaseOrderId: receipt.purchaseOrderId,
      purchaseOrderLineId: receipt.purchaseOrderLineId,
      quantity: 5,
      unitPrice: invoicePrice,
      postingDate: adjustmentDate ?? dates.p1Late
    })
  );
  if (issued > 0) {
    await postedOnDate(f, adjustmentDate ?? dates.p1Late, () =>
      shipPartsQuantity(f, { key: "during", quantity: issued })
    );
  }
  unwrap(
    await postedOnDate(f, voidDate ?? adjustmentDate ?? dates.p2Start, () =>
      invokePosting(
        handlesOf(f.ctx),
        "post-purchase-invoice",
        { type: "void", invoiceId },
        postPurchaseInvoice
      )
    )
  );
}

test("Average stock opens at the pre-void invoice price and promotes the reversal only once", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  await db
    .updateTable("itemCost")
    .set({ costingMethod: "Average", unitCost: 0 })
    .where("companyId", "=", f.companyId)
    .where("itemId", "=", f.partId)
    .execute();
  await receiveAndVoidPriceAdjustment(f, {
    adjustmentDate: f.beforeCutover,
    voidDate: f.cutoverDate
  });
  const opening = await getCutoverInventoryValuation(db, {
    companyId: f.companyId,
    cutoverDate: f.cutoverDate
  });
  expect(opening.total).toBe(60);
  expect(await valuationSumAsOf(db, f.companyId, f.beforeCutover)).toEqual({
    qty: 5,
    total: 60
  });
  unwrap(
    await prepareAndActivate(f, {
      preservePreCutoverLayers: true,
      inventoryDebit: opening.total,
      payablesCredit: 60,
      expectedInventoryTotal: opening.total
    })
  );
  expect(await valuationSumAsOf(db, f.companyId, null)).toEqual({
    qty: 5,
    total: 50
  });
  expect(await glBalance(f, "inventory")).toBe(50);
  expect(await glBalance(f, "grni")).toBe(50);
  expect(await glBalance(f, "payables")).toBe(0);
});

test("a later invoice void preserves the receipt price adjustment through the day before the void", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  const dates = historicalMonthsFor(f.today);
  await activateCleanAt(f, dates.p1Start);
  await receiveAndVoidPriceAdjustment(f);
  // The $10 write-up raises stock from $50 to $60 until its reversal.
  expect(
    (await tieOutByAccount(db, f.companyId, dates.p1End)).get("rawMaterials")
  ).toMatchObject({
    subledgerValue: 60,
    glBalance: 60,
    variance: 0
  });
  expect(
    (await tieOutByAccount(db, f.companyId, dates.p2Start)).get("rawMaterials")
  ).toMatchObject({
    subledgerValue: 50,
    glBalance: 50,
    variance: 0
  });
  expect(await valuationSumAsOf(db, f.companyId, null)).toEqual({
    qty: 5,
    total: 50
  });
  await shipFiveParts(f);
  expect(await glBalance(f, "cogs")).toBe(50);
});

test("a later invoice void releases only the on-hand share and credits purchase variance for the issued share", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  const dates = historicalMonthsFor(f.today);
  await activateCleanAt(f, dates.p1Start);
  await receiveAndVoidPriceAdjustment(f, { issued: 2 });
  expect(
    (await tieOutByAccount(db, f.companyId, dates.p1End)).get("rawMaterials")
  ).toMatchObject({ subledgerValue: 36, glBalance: 36, variance: 0 });
  expect(
    (await tieOutByAccount(db, f.companyId, dates.p2Start)).get("rawMaterials")
  ).toMatchObject({ subledgerValue: 30, glBalance: 30, variance: 0 });
  expect(await valuationSumAsOf(db, f.companyId, null)).toEqual({
    qty: 3,
    total: 30
  });
  expect(await glBalance(f, "travel")).toBe(-4);
  expect(await glBalance(f, "cogs")).toBe(24);
});

test.for([
  { issued: 5, invoicePrice: 12, inventory: 0, variance: -10 },
  { issued: 5, invoicePrice: 8, inventory: 0, variance: 10 },
  { issued: 3, invoicePrice: 12, inventory: 14, variance: 0 }
])(
  "an Average invoice void uses purchase variance only for an empty pool ($issued shipped at $invoicePrice per unit)",
  async ({ issued, invoicePrice, inventory, variance }, { db }) => {
    const f = await createUnbookedCompany(db);
    const dates = historicalMonthsFor(f.today);
    await db
      .updateTable("itemCost")
      .set({ costingMethod: "Average", unitCost: 0 })
      .where("companyId", "=", f.companyId)
      .where("itemId", "=", f.partId)
      .execute();
    await activateCleanAt(f, dates.p1Start);
    await receiveAndVoidPriceAdjustment(f, { issued, invoicePrice });
    expect(await glBalance(f, "inventory")).toBe(inventory);
    expect(await glBalance(f, "travel")).toBe(variance);
    expect(await glBalance(f, "cogs")).toBe(issued * invoicePrice);
    expect(await valuationSumAsOf(db, f.companyId, dates.p1End)).toEqual({
      qty: 5 - issued,
      total: (5 - issued) * invoicePrice
    });
    expect(await valuationSumAsOf(db, f.companyId, null)).toEqual({
      qty: 5 - issued,
      total: inventory
    });
    // The next receipt must not inherit a cost left behind in an empty pool.
    await postedOnDate(f, dates.p2Day5, () =>
      receivePartsAt(f, { id: "restock", quantity: 4, unitPrice: 10 })
    );
    expect(
      (await tieOutByAccount(db, f.companyId, dates.p2End)).get("rawMaterials")
    ).toMatchObject({
      subledgerValue: inventory + 40,
      glBalance: inventory + 40,
      variance: 0
    });
    expect(await valuationSumAsOf(db, f.companyId, null)).toEqual({
      qty: 9 - issued,
      total: inventory + 40
    });
  }
);

test.for([false, true])(
  "a post-cutover void reverses the original payable once after the last unit shipped (preserve %s)",
  async (preservePreCutoverLayers, { db }) => {
    const f = await createUnbookedCompany(db);
    await receiveAndVoidPriceAdjustment(f, {
      adjustmentDate: f.beforeCutover,
      voidDate: f.today,
      issued: 5
    });

    const net = await prepareAndActivate(f, {
      preservePreCutoverLayers,
      inventoryDebit: 0,
      grniCredit: 50,
      retainedEarningsCredit: -50
    });
    expect(net.error?.message).toContain("Reconcile control accounts");

    unwrap(
      await prepareAndActivate(f, {
        preservePreCutoverLayers,
        inventoryDebit: 0,
        payablesCredit: 60,
        retainedEarningsCredit: -60
      })
    );
    expect(await glBalance(f, "inventory")).toBe(0);
    expect(await glBalance(f, "grni")).toBe(50);
    expect(await glBalance(f, "payables")).toBe(0);
    expect(await glBalance(f, "travel")).toBe(-10);
  }
);

test("a later invoice void needs the original cost layer when units remain at cutover", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  await receiveAndVoidPriceAdjustment(f, {
    adjustmentDate: f.beforeCutover,
    voidDate: f.today,
    issued: 2
  });
  const opening = {
    inventoryDebit: 36,
    payablesCredit: 60,
    retainedEarningsCredit: -24
  };

  const reset = await prepareAndActivate(f, {
    ...opening,
    preservePreCutoverLayers: false
  });
  expect(reset.error?.message).toContain("Preserve");
  unwrap(
    await prepareAndActivate(f, { ...opening, preservePreCutoverLayers: true })
  );
  expect(await glBalance(f, "inventory")).toBe(30);
  expect(await glBalance(f, "grni")).toBe(50);
  expect(await glBalance(f, "payables")).toBe(0);
  expect(await glBalance(f, "travel")).toBe(-4);
  await shipPartsQuantity(f, { key: "after", quantity: 3 });
  expect(await glBalance(f, "cogs")).toBe(30);
  expect(await glBalance(f, "inventory")).toBe(0);
});

test("resetting opening layers honors a later invoice void after an interim shipment", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  await receiveAndVoidPriceAdjustment(f, {
    adjustmentDate: f.cutoverDate,
    receiveOnCutover: true,
    issued: 2
  });
  await activateCleanAt(f, f.cutoverDate);
  expect(await glBalance(f, "cogs")).toBe(24);
  await shipPartsQuantity(f, { key: "after", quantity: 3 });
  expect(await glBalance(f, "cogs")).toBe(54);
  expect(await glBalance(f, "inventory")).toBe(0);
});

test.for([
  { timing: "before", issueDuringInvoice: false },
  { timing: "before", issueDuringInvoice: true },
  { timing: "on", issueDuringInvoice: false },
  { timing: "on", issueDuringInvoice: true }
])(
  "preserving opening layers honors an invoice void $timing cutover (interim shipment $issueDuringInvoice)",
  async ({ timing, issueDuringInvoice }, { db }) => {
    const f = await createUnbookedCompany(db);
    await receiveAndVoidPriceAdjustment(f, {
      adjustmentDate: timing === "on" ? f.cutoverDate : undefined,
      issued: issueDuringInvoice ? 2 : 0
    });
    const shippedBefore = timing === "before" && issueDuringInvoice;
    unwrap(
      await prepareAndActivate(f, {
        preservePreCutoverLayers: true,
        inventoryDebit: shippedBefore ? 30 : 50,
        grniCredit: 50,
        retainedEarningsCredit: shippedBefore ? -20 : 0
      })
    );
    if (issueDuringInvoice) {
      expect(await glBalance(f, "cogs")).toBe(shippedBefore ? 0 : 24);
      await shipPartsQuantity(f, { key: "after", quantity: 3 });
      expect(await glBalance(f, "cogs")).toBe(shippedBefore ? 30 : 54);
      expect(await glBalance(f, "inventory")).toBe(0);
    } else {
      await shipFiveParts(f);
      expect(await glBalance(f, "cogs")).toBe(50);
    }
  }
);

test("a later standard changes current valuation without blocking current or historical reconciliation", async ({
  company: f,
  db
}) => {
  const dates = historicalMonthsFor(f.today);
  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("companySettings")
      .set({
        accountingCutoverDate: dates.p1Start,
        accountingActivatedAt: datetime.timestamp()
      })
      .where("id", "=", f.companyId)
      .execute();
    await trx
      .insertInto("accountingPeriod")
      .values([
        {
          id: `${f.prefix}-p1`,
          startDate: dates.p1Start,
          endDate: dates.p1End,
          fiscalYear: parseDate(dates.p1Start).year,
          periodNumber: parseDate(dates.p1Start).month,
          status: "Active",
          closeStatus: "Open",
          companyId: f.companyId,
          createdBy: USER
        },
        {
          id: `${f.prefix}-p2`,
          startDate: dates.p2Start,
          endDate: dates.p2End,
          fiscalYear: parseDate(dates.p2Start).year,
          periodNumber: parseDate(dates.p2Start).month,
          status: "Active",
          closeStatus: "Open",
          companyId: f.companyId,
          createdBy: USER
        },
        {
          id: `${f.prefix}-p3`,
          startDate: f.cutoverDate,
          endDate: f.periodEnd,
          fiscalYear: f.fiscalYear,
          periodNumber: f.periodNumber,
          status: "Active",
          closeStatus: "Open",
          companyId: f.companyId,
          createdBy: USER
        }
      ])
      .execute();
  });

  await postedOnDate(f, dates.p1Early, () => postStandardCostJob(f, 12));
  await postedOnDate(f, dates.p1Late, () =>
    shipPartsQuantity(f, { key: "std", itemId: f.assemblyId, quantity: 4 })
  );
  // A new standard revalues the six remaining units. It cannot change prior receipts.
  await setStandardCost(f, 18);

  // Historical dates MUST keep $10 standard cost and $0 FG variance.
  expect(await valuationSumAsOf(db, f.companyId, dates.p1Early)).toEqual({
    qty: 10,
    total: 100
  });
  expect(
    (await tieOutByAccount(db, f.companyId, dates.p1Early)).get("finishedGoods")
  ).toMatchObject({ subledgerValue: 100, glBalance: 100, variance: 0 });

  expect(await valuationSumAsOf(db, f.companyId, dates.p1Late)).toEqual({
    qty: 6,
    total: 60
  });
  expect(
    (await tieOutByAccount(db, f.companyId, dates.p1Late)).get("finishedGoods")
  ).toMatchObject({ subledgerValue: 60, glBalance: 60, variance: 0 });

  // Later standardCost update must not trigger a false STANDARD_COST_JOB_MISMATCH on p1Late.
  expect(
    await getInventoryReconciliationEligibility(db, f.companyId, dates.p1Late)
  ).toEqual({
    allowed: true,
    companyToday: f.today
  });

  // Current valuation reflects the updated $18 standard (6 * $18 = $108).
  expect(await valuationSumAsOf(db, f.companyId, null)).toEqual({
    qty: 6,
    total: 108
  });
  expect(
    await getInventoryReconciliationEligibility(db, f.companyId, f.today)
  ).toEqual({ allowed: true, companyToday: f.today });
  expect(
    (await tieOutByAccount(db, f.companyId, f.today)).get("finishedGoods")
  ).toMatchObject({ subledgerValue: 108, glBalance: 60, variance: 48 });
});

test("M3 historical Average-cost valuation reproduces the moving average at each past date", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  const dates = historicalMonthsFor(f.today);
  await db
    .updateTable("itemCost")
    .set({ costingMethod: "Average", unitCost: 0 })
    .where("companyId", "=", f.companyId)
    .where("itemId", "=", f.partId)
    .execute();
  await activateCleanAt(f, dates.p1Start);

  // p1Early: receive 10 @ $10 -> moving avg = $10, value = $100.
  await postedOnDate(f, dates.p1Early, () =>
    receivePartsAt(f, { id: "avg-1", quantity: 10, unitPrice: 10 })
  );
  // p1Late: ship 4 @ $10 -> remaining 6 @ $10 = $60.
  await postedOnDate(f, dates.p1Late, () =>
    shipPartsQuantity(f, { key: "avg-ship", quantity: 4 })
  );
  // today: receive 6 @ $20 -> live moving avg jumps to $15, value = $180.
  await receivePartsAt(f, { id: "avg-2", quantity: 6, unitPrice: 20 });

  expect(await valuationSumAsOf(db, f.companyId, dates.p1Early)).toEqual({
    qty: 10,
    total: 100
  });
  expect(
    (await tieOutByAccount(db, f.companyId, dates.p1Early)).get("rawMaterials")
  ).toMatchObject({ subledgerValue: 100, glBalance: 100, variance: 0 });

  expect(await valuationSumAsOf(db, f.companyId, dates.p1Late)).toEqual({
    qty: 6,
    total: 60
  });
  expect(
    (await tieOutByAccount(db, f.companyId, dates.p1Late)).get("rawMaterials")
  ).toMatchObject({ subledgerValue: 60, glBalance: 60, variance: 0 });

  expect(await valuationSumAsOf(db, f.companyId, f.today)).toEqual({
    qty: 12,
    total: 180
  });
  expect(
    (await tieOutByAccount(db, f.companyId, f.today)).get("rawMaterials")
  ).toMatchObject({ subledgerValue: 180, glBalance: 180, variance: 0 });
});

test("M3 two sites sharing the same inventory GL account keep accurate location-filtered values and company-wide tie-out", async ({
  db,
  client
}) => {
  const f = await createUnbookedCompany(db);
  const dates = historicalMonthsFor(f.today);
  const siteB = `${f.prefix}-loc-b`;
  const itemB = `${f.prefix}-part-b`;
  const itemShared = `${f.prefix}-part-shared`;

  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("location")
      .values({ ...locationOf(f, siteB), name: "Site B Warehouse" })
      .execute();
    await trx
      .insertInto("item")
      .values([
        {
          id: itemB,
          readableId: `${f.prefix}-PART-B`,
          name: "Site B Bracket",
          type: "Part",
          itemTrackingType: "Inventory",
          replenishmentSystem: "Buy",
          companyId: f.companyId,
          createdBy: USER
        },
        {
          id: itemShared,
          readableId: `${f.prefix}-PART-SH`,
          name: "Shared Bolt",
          type: "Part",
          itemTrackingType: "Inventory",
          replenishmentSystem: "Buy",
          companyId: f.companyId,
          createdBy: USER
        }
      ])
      .execute();
    await trx
      .updateTable("itemCost")
      .set({ costingMethod: "FIFO" })
      .where("companyId", "=", f.companyId)
      .where("itemId", "in", [itemB, itemShared])
      .execute();
  });
  await activateCleanAt(f, dates.p1Start);

  // On p1Early:
  // - Site A: partA 5 @ $10 = $50; itemShared 4 @ $15 = $60
  // - Site B: itemB 5 @ $20 = $100; itemShared 6 @ $25 = $150
  // itemShared company pool = 10 units @ $210 ($21/unit -> Site A $84, Site B $126).
  // All three Buy items map to rawMaterialsAccount ($360 total).
  await postedOnDate(f, dates.p1Early, async () => {
    await receivePartsAt(f, {
      id: "site-a",
      itemId: f.partId,
      locationId: f.locationId,
      quantity: 5,
      unitPrice: 10
    });
    await receivePartsAt(f, {
      id: "site-b",
      itemId: itemB,
      locationId: siteB,
      quantity: 5,
      unitPrice: 20
    });
    await receivePartsAt(f, {
      id: "shared-a",
      itemId: itemShared,
      locationId: f.locationId,
      quantity: 4,
      unitPrice: 15
    });
    await receivePartsAt(f, {
      id: "shared-b",
      itemId: itemShared,
      locationId: siteB,
      quantity: 6,
      unitPrice: 25
    });
  });

  // Today: replace stock at higher prices so live costs differ from p1Early.
  await shipFiveParts(f);
  await receivePartsAt(f, {
    id: "site-a-new",
    itemId: f.partId,
    locationId: f.locationId,
    quantity: 5,
    unitPrice: 40
  });

  // Location-filtered display for Site A uses company-wide pool unitCost ($21) for itemShared,
  // NOT $210 / 4 = $52.50!
  const siteAVal = await getInventoryValuation(client, f.companyId, {
    asOfDate: dates.p1Early,
    locationId: f.locationId
  });
  expect(siteAVal.error).toBeNull();
  const siteAByItem = new Map(
    (siteAVal.data ?? []).map((row) => [
      row.itemId,
      {
        qty: round(Number(row.quantityOnHand)),
        unitCost: round(Number(row.unitCost)),
        totalValue: round(Number(row.totalValue))
      }
    ])
  );
  expect(siteAByItem.get(f.partId)).toEqual({
    qty: 5,
    unitCost: 10,
    totalValue: 50
  });
  expect(siteAByItem.get(itemShared)).toEqual({
    qty: 4,
    unitCost: 21,
    totalValue: 84
  });
  expect(siteAByItem.has(itemB)).toBe(false);

  const siteBVal = await getInventoryValuation(client, f.companyId, {
    asOfDate: dates.p1Early,
    locationId: siteB
  });
  expect(siteBVal.error).toBeNull();
  const siteBByItem = new Map(
    (siteBVal.data ?? []).map((row) => [
      row.itemId,
      {
        qty: round(Number(row.quantityOnHand)),
        unitCost: round(Number(row.unitCost)),
        totalValue: round(Number(row.totalValue))
      }
    ])
  );
  expect(siteBByItem.get(itemB)).toEqual({
    qty: 5,
    unitCost: 20,
    totalValue: 100
  });
  expect(siteBByItem.get(itemShared)).toEqual({
    qty: 6,
    unitCost: 21,
    totalValue: 126
  });

  // Company-wide tie-out sums all sites ($50 + $100 + $84 + $126 = $360) and ties to GL.
  expect(
    (await tieOutByAccount(db, f.companyId, dates.p1Early)).get("rawMaterials")
  ).toMatchObject({ subledgerValue: 360, glBalance: 360, variance: 0 });
});

test("M3 zero-quantity inventory accounts with residual GL balances remain visible in get_inventory_tie_out", async ({
  db,
  client
}) => {
  const f = await createUnbookedCompany(db);
  const dates = historicalMonthsFor(f.today);
  await activateCleanAt(f, dates.p1Start);

  await postedOnDate(f, dates.p1Early, () =>
    receivePartsAt(f, { id: "zero-qty", quantity: 5, unitPrice: 10 })
  );
  await postedOnDate(f, dates.p1Late, () => shipFiveParts(f));

  // Residual Posted GL balances on both rawMaterials (+25) and finishedGoods (-15)
  // while physical inventory quantity on hand is 0.
  const period = await db
    .selectFrom("accountingPeriod")
    .select("id")
    .where("companyId", "=", f.companyId)
    .where("startDate", "<=", dates.p1Late)
    .where("endDate", ">=", dates.p1Late)
    .executeTakeFirstOrThrow();
  await seedBatch(f, async (trx) => {
    const j = await trx
      .insertInto("journal")
      .values({
        companyId: f.companyId,
        journalEntryId: `${f.prefix}-RESIDUAL`,
        description: "Residual GL balance on zero-quantity inventory accounts",
        postingDate: dates.p1Late,
        sourceType: "Manual",
        status: "Posted",
        accountingPeriodId: period.id,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const ref = `${f.prefix}-res-ref`;
    await trx
      .insertInto("journalLine")
      .values([
        {
          companyId: f.companyId,
          journalId: j.id,
          accountId: f.account("inventory"),
          description: "Residual RM",
          amount: 25,
          journalLineReference: ref
        },
        {
          companyId: f.companyId,
          journalId: j.id,
          accountId: f.account("finished-goods"),
          description: "Residual FG",
          amount: -15,
          journalLineReference: ref
        },
        {
          companyId: f.companyId,
          journalId: j.id,
          accountId: f.account("scrap"),
          description: "Offset",
          amount: -10,
          journalLineReference: ref
        }
      ])
      .execute();
  });

  // Valuation detail returns 0 rows on p1Late (zero physical stock).
  const val = await getInventoryValuation(client, f.companyId, {
    asOfDate: dates.p1Late
  });
  expect(val.error).toBeNull();
  expect(val.data).toEqual([]);

  // Tie-out MUST keep both zero-quantity accounts visible with their residual GL balances.
  const tieOut = await tieOutByAccount(db, f.companyId, dates.p1Late);
  expect(tieOut.get("rawMaterials")).toMatchObject({
    accountId: f.account("inventory"),
    subledgerValue: 0,
    glBalance: 25,
    variance: -25
  });
  expect(tieOut.get("finishedGoods")).toMatchObject({
    accountId: f.account("finished-goods"),
    subledgerValue: 0,
    glBalance: -15,
    variance: 15
  });
});

test("M3 complete valuation and tie-out handle 4,200 items across five PostgREST pages", async ({
  db,
  client
}) => {
  const f = await createUnbookedCompany(db);
  const dates = historicalMonthsFor(f.today);
  await activateCleanAt(f, dates.p1Start);

  const ROW_COUNT = 4200;
  const itemIds = Array.from(
    { length: ROW_COUNT },
    (_, i) => `${f.prefix}-bulk-${String(i).padStart(4, "0")}`
  );
  const period = await db
    .selectFrom("accountingPeriod")
    .select("id")
    .where("companyId", "=", f.companyId)
    .where("startDate", "<=", dates.p1Early)
    .where("endDate", ">=", dates.p1Early)
    .executeTakeFirstOrThrow();

  await seedBatch(f, async (trx) => {
    const chunkSize = 250;
    for (let i = 0; i < ROW_COUNT; i += chunkSize) {
      const slice = itemIds.slice(i, i + chunkSize);
      await trx
        .insertInto("item")
        .values(
          slice.map((id, offset) => ({
            id,
            readableId: `${f.prefix}-B-${String(i + offset).padStart(4, "0")}`,
            name: `Bulk Item ${i + offset}`,
            type: "Part" as const,
            itemTrackingType: "Inventory" as const,
            replenishmentSystem: "Buy" as const,
            companyId: f.companyId,
            createdBy: USER
          }))
        )
        .execute();
      await trx
        .insertInto("itemLedger")
        .values(
          slice.map((itemId) =>
            buildItemLedgerRow({
              postingDate: dates.p1Early,
              entryType: "Purchase",
              documentType: null,
              documentId: null,
              itemId,
              locationId: f.locationId,
              storageUnitId: null,
              trackedEntityId: null,
              quantity: 2,
              companyId: f.companyId,
              createdBy: USER
            })
          )
        )
        .execute();
      await trx
        .insertInto("costLedger")
        .values(
          slice.map((itemId) =>
            importedCostLayer({
              itemLedgerType: "Purchase",
              itemId,
              postingDate: dates.p1Early,
              quantity: 2,
              cost: 20,
              companyId: f.companyId
            })
          )
        )
        .execute();
    }

    // Each item adds two units at $10 to the posted inventory balance.
    const j = await trx
      .insertInto("journal")
      .values({
        companyId: f.companyId,
        journalEntryId: `${f.prefix}-BULK-1`,
        description: "Bulk stock receipt",
        postingDate: dates.p1Early,
        sourceType: "Purchase Receipt",
        status: "Posted",
        accountingPeriodId: period.id,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const ref = `${f.prefix}-bulk-ref`;
    await trx
      .insertInto("journalLine")
      .values([
        {
          companyId: f.companyId,
          journalId: j.id,
          accountId: f.account("inventory"),
          description: "Bulk RM",
          amount: ROW_COUNT * 20,
          journalLineReference: ref
        },
        {
          companyId: f.companyId,
          journalId: j.id,
          accountId: f.account("grni"),
          description: "Bulk GRNI",
          amount: -ROW_COUNT * 20,
          journalLineReference: ref
        }
      ])
      .execute();

    // Add later movement on today at $50/unit for the first 25 items to ensure
    // historical valuation ignores today's cost changes.
    const laterSlice = itemIds.slice(0, 25);
    await trx
      .insertInto("itemLedger")
      .values(
        laterSlice.map((itemId) =>
          buildItemLedgerRow({
            postingDate: f.today,
            entryType: "Purchase",
            documentType: null,
            documentId: null,
            itemId,
            locationId: f.locationId,
            storageUnitId: null,
            trackedEntityId: null,
            quantity: 2,
            companyId: f.companyId,
            createdBy: USER
          })
        )
      )
      .execute();
    await trx
      .insertInto("costLedger")
      .values(
        laterSlice.map((itemId) =>
          importedCostLayer({
            itemLedgerType: "Purchase",
            itemId,
            postingDate: f.today,
            quantity: 2,
            cost: 100,
            companyId: f.companyId
          })
        )
      )
      .execute();
  });

  // getInventoryValuation pages past PostgREST's 1,000-row cap via fetchAll.
  // Check each requested range as well as the final count and value.
  const rangesRequested: [number, number][] = [];
  const spiedClient = new Proxy(client, {
    get(target, prop, receiver) {
      if (prop === "rpc") {
        return (...rpcArgs: Parameters<typeof client.rpc>) => {
          const query = target.rpc(...rpcArgs);
          const originalRange = query.range.bind(query);
          query.range = (from: number, to: number) => {
            rangesRequested.push([from, to]);
            return originalRange(from, to);
          };
          return query;
        };
      }
      return Reflect.get(target, prop, receiver);
    }
  });

  const fullDetail = await getInventoryValuation(spiedClient, f.companyId, {
    asOfDate: dates.p1Early
  });
  expect(fullDetail.error).toBeNull();
  expect(rangesRequested).toEqual(
    Array.from({ length: Math.ceil(ROW_COUNT / 1000) }, (_, i) => [
      1000 * i,
      1000 * (i + 1) - 1
    ])
  );
  expect(fullDetail.data).toHaveLength(ROW_COUNT);
  expect(new Set((fullDetail.data ?? []).map((r) => r.itemId)).size).toBe(
    ROW_COUNT
  );
  const detailTotal = round(
    (fullDetail.data ?? []).reduce((sum, r) => sum + Number(r.totalValue), 0)
  );
  expect(detailTotal).toBe(ROW_COUNT * 20);

  // getInventoryValuationTieOut aggregates completely inside Postgres, independent of
  // PostgREST's 1,000-row response cap.
  const tieOut = await getInventoryValuationTieOut(
    client,
    f.companyId,
    dates.p1Early
  );
  expect(tieOut.error).toBeNull();
  expect(
    tieOut.data?.find((row) => row.accountId === f.account("inventory"))
  ).toMatchObject({
    subledgerValue: ROW_COUNT * 20,
    glBalance: ROW_COUNT * 20,
    variance: 0
  });
});

test("M3 period reopen, backdated movement, and repeated stock replacement preserve close reproducibility", async ({
  db
}) => {
  const f = await createUnbookedCompany(db);
  const dates = historicalMonthsFor(f.today);
  await activateCleanAt(f, dates.p1Start);

  // Period 1 (p1Early): receive 5 @ $10 ($50).
  await postedOnDate(f, dates.p1Early, () =>
    receivePartsAt(f, { id: "p1-open", quantity: 5, unitPrice: 10 })
  );

  // Close Period 1 and capture close valuation ($50).
  const p1 = await db
    .selectFrom("accountingPeriod")
    .select("id")
    .where("companyId", "=", f.companyId)
    .where("startDate", "=", dates.p1Start)
    .executeTakeFirstOrThrow();
  await db
    .updateTable("accountingPeriod")
    .set({ closeStatus: "Closed" })
    .where("companyId", "=", f.companyId)
    .where("id", "=", p1.id)
    .execute();

  expect(await valuationSumAsOf(db, f.companyId, dates.p1End)).toEqual({
    qty: 5,
    total: 50
  });

  // Period 2 (p2Day5): ship 5 (-$50) and restock 5 @ $20 (+$100).
  await postedOnDate(f, dates.p2Day5, async () => {
    await shipFiveParts(f);
    await receivePartsAt(f, { id: "p2-rep", quantity: 5, unitPrice: 20 });
  });

  // Closed Period 1 still reproduces exact $50.
  expect(await valuationSumAsOf(db, f.companyId, dates.p1End)).toEqual({
    qty: 5,
    total: 50
  });
  expect(
    (await tieOutByAccount(db, f.companyId, dates.p1End)).get("rawMaterials")
  ).toMatchObject({ subledgerValue: 50, glBalance: 50, variance: 0 });

  // Reopen Period 1, post a backdated receipt of 3 @ $14 (+$42) on p1Late, and re-close Period 1.
  await db
    .updateTable("accountingPeriod")
    .set({ closeStatus: "Open" })
    .where("companyId", "=", f.companyId)
    .where("id", "=", p1.id)
    .execute();
  await postedOnDate(f, dates.p1Late, () =>
    receivePartsAt(f, { id: "p1-backdated", quantity: 3, unitPrice: 14 })
  );
  await db
    .updateTable("accountingPeriod")
    .set({ closeStatus: "Closed" })
    .where("companyId", "=", f.companyId)
    .where("id", "=", p1.id)
    .execute();

  // Today: ship all 8 remaining units and replace with 8 @ $30 ($240).
  await shipPartsQuantity(f, { key: "p2-clear", quantity: 8 });
  await receivePartsAt(f, { id: "p2-rep-2", quantity: 8, unitPrice: 30 });

  // Every historical point reproduces cleanly with $0 GL variance:
  // 1. p1Early (before backdated entry): 5 units = $50
  expect(await valuationSumAsOf(db, f.companyId, dates.p1Early)).toEqual({
    qty: 5,
    total: 50
  });
  expect(
    (await tieOutByAccount(db, f.companyId, dates.p1Early)).get("rawMaterials")
  ).toMatchObject({ subledgerValue: 50, glBalance: 50, variance: 0 });

  // 2. p1End (re-closed Period 1 with backdated receipt): 8 units = $92
  expect(await valuationSumAsOf(db, f.companyId, dates.p1End)).toEqual({
    qty: 8,
    total: 92
  });
  expect(
    (await tieOutByAccount(db, f.companyId, dates.p1End)).get("rawMaterials")
  ).toMatchObject({ subledgerValue: 92, glBalance: 92, variance: 0 });

  // 3. p2Day5 (Period 2 after first replacement): 8 units = $142
  expect(await valuationSumAsOf(db, f.companyId, dates.p2Day5)).toEqual({
    qty: 8,
    total: 142
  });
  expect(
    (await tieOutByAccount(db, f.companyId, dates.p2Day5)).get("rawMaterials")
  ).toMatchObject({ subledgerValue: 142, glBalance: 142, variance: 0 });

  // 4. Today (after second replacement): 8 units = $240
  expect(await valuationSumAsOf(db, f.companyId, f.today)).toEqual({
    qty: 8,
    total: 240
  });
  expect(
    (await tieOutByAccount(db, f.companyId, f.today)).get("rawMaterials")
  ).toMatchObject({ subledgerValue: 240, glBalance: 240, variance: 0 });
});

test("M3 voided post-cutover receipt respects void date and missing historical cost history keeps reconciliation guard active", async ({
  db,
  client
}) => {
  const f = await createUnbookedCompany(db);
  const dates = historicalMonthsFor(f.today);
  await activateCleanAt(f, dates.p1Start);

  // 1. Receive 5 @ $10 on p1Early, then void that receipt on p1Late.
  const received = await postedOnDate(f, dates.p1Early, () =>
    receivePartsAt(f, { id: "void-test", quantity: 5, unitPrice: 10 })
  );
  await postedOnDate(f, dates.p1Late, async () => {
    unwrap(
      await invokePosting(
        handlesOf(f.ctx),
        "post-receipt",
        { type: "void", receiptId: received.receiptId },
        postReceipt
      )
    );
  });

  // Before void date (p1Early): stock was on hand -> $50, GL = $50, variance = $0.
  expect(await valuationSumAsOf(db, f.companyId, dates.p1Early)).toEqual({
    qty: 5,
    total: 50
  });
  expect(
    (await tieOutByAccount(db, f.companyId, dates.p1Early)).get("rawMaterials")
  ).toMatchObject({ subledgerValue: 50, glBalance: 50, variance: 0 });

  // On and after void date (p1Late): stock is 0 -> $0, GL = $0, variance = $0.
  expect(await valuationSumAsOf(db, f.companyId, dates.p1Late)).toEqual({
    qty: 0,
    total: 0
  });
  expect(
    (await tieOutByAccount(db, f.companyId, dates.p1Late)).get("rawMaterials")
  ).toMatchObject({ subledgerValue: 0, glBalance: 0, variance: 0 });

  // 2. If a stocked item on a post-cutover historical date has itemLedger rows
  //    but NO dated costLedger history, reconciliation MUST stay blocked.
  const uncostedItemId = `${f.prefix}-uncosted`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("item")
      .values({
        id: uncostedItemId,
        readableId: `${f.prefix}-UNCOST`,
        name: "Uncosted Legacy Part",
        type: "Part",
        itemTrackingType: "Inventory",
        replenishmentSystem: "Buy",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("itemLedger")
      .values(
        buildItemLedgerRow({
          postingDate: dates.p1Early,
          entryType: "Positive Adjmt.",
          documentType: null,
          documentId: null,
          itemId: uncostedItemId,
          locationId: f.locationId,
          storageUnitId: null,
          trackedEntityId: null,
          quantity: 3,
          companyId: f.companyId,
          createdBy: USER
        })
      )
      .execute();
  });

  const seqBefore = await journalSequenceNext(db, f.companyId);
  const eligibility = await getInventoryReconciliationEligibility(
    db,
    f.companyId,
    dates.p1Early
  );
  expect(eligibility).toMatchObject({
    allowed: false,
    code: "HISTORICAL_VALUATION_UNVERIFIED",
    companyToday: f.today,
    missingHistoricalCostItemCount: 1
  });

  const blocked = await createInventoryReconciliationJournal(
    client,
    db,
    f.companyId,
    { asOfDate: dates.p1Early, userId: USER }
  );
  expect(blocked.data).toBeNull();
  expect(blocked.error?.message).toMatch(/dated cost history/i);
  expect(await draftReconciliationJournals(db, f.companyId)).toHaveLength(0);
  expect(await journalSequenceNext(db, f.companyId)).toBe(seqBefore);
});

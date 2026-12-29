// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  getCutoverInventoryValuation,
  saveOpeningTrialBalance,
  setCutoverItemCost
} from "@carbon/database/accounting-cutover-reads";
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
import type { Db } from "@tests/helpers/database";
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
  getInventoryReconciliationEligibility as getInventoryReconciliationEligibilityOp
} from "~/modules/inventory/inventory.server";
import {
  assertReconciliationAllowed,
  createInventoryReconciliationJournal,
  findInventoryReconciliationDraft,
  getInventoryReconciliationEligibility,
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
import {
  buildCostLedgerRow,
  buildItemLedgerRow,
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

async function seedStandardCostJob(
  f: Company,
  unitPrice: number,
  standardCost = 10
) {
  await stampCutover(f);
  await seedBatch(f, (trx) =>
    trx
      .updateTable("itemCost")
      .set({ costingMethod: "Standard", standardCost })
      .where("companyId", "=", f.companyId)
      .where("itemId", "=", f.assemblyId)
      .execute()
  );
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

test("M3 containment: historical reconciliation draft is refused before sequence allocation after stock replacement", async ({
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

  // Confirm historical tie-out initially shows zero variance.
  const priorTieOut = await getInventoryValuationTieOut(
    client,
    f.companyId,
    historicalDate
  );
  expect(priorTieOut.error).toBeNull();
  const priorInventoryRow = priorTieOut.data?.find(
    (row) => row.accountId === f.account("inventory")
  );
  expect(Number(priorInventoryRow?.variance ?? 0)).toBe(0);

  // Today, sell the 5 opening units (@ $10) and replace them with 5 units @ $20.
  await shipFiveParts(f);
  await receiveFiveParts(f, { id: "replacement", unitPrice: 20 });
  expect(await glBalance(f, "inventory")).toBe(100);

  // The historical tie-out currently reports a phantom +$50 variance because
  // dated valuation applies today's $20 layer cost to historical quantities.
  const afterTieOut = await getInventoryValuationTieOut(
    client,
    f.companyId,
    historicalDate
  );
  expect(afterTieOut.error).toBeNull();
  const afterInventoryRow = afterTieOut.data?.find(
    (row) => row.accountId === f.account("inventory")
  );
  expect(Number(afterInventoryRow?.variance ?? 0)).toBe(50);

  // Eligibility must block the historical date with the exact server-derived reason.
  const eligibility = await getInventoryReconciliationEligibility(
    db,
    f.companyId,
    historicalDate
  );
  expect(eligibility).toMatchObject({
    allowed: false,
    code: "HISTORICAL_VALUATION_UNVERIFIED",
    companyToday: f.today
  });

  const seqBefore = await journalSequenceNext(db, f.companyId);

  // Both direct service and defined operation must refuse BEFORE sequence allocation.
  const serviceResult = await createInventoryReconciliationJournal(
    client,
    db,
    f.companyId,
    { asOfDate: historicalDate, userId: USER }
  );
  expect(serviceResult.data).toBeNull();
  expect(serviceResult.error?.message).toContain(historicalDate);
  expect(serviceResult.error?.message).toContain(f.today);

  const opResult = await createInventoryReconciliationJournalOp(
    operationContext(
      {
        companyId: f.companyId,
        groupId: f.groupId,
        db
      },
      client,
      USER
    ),
    { asOfDate: historicalDate }
  );
  expect(opResult.isErr()).toBe(true);

  // Zero draft journals created and sequence counter completely unchanged.
  expect(await draftReconciliationJournals(db, f.companyId)).toHaveLength(0);
  expect(await journalSequenceNext(db, f.companyId)).toBe(seqBefore);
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
    const order = await seedStandardCostJob(f, unitPrice, 10);
    // Live standard-cost receipts now book at standard cost after the Task 6
    // fix; simulate pre-fix books recording actual cost so the M3 guard is
    // still proven against historically affected data.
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
  f: UnbookedCompany,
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
        {
          ...buildCostLedgerRow({
            entryType: "Purchase",
            documentType: null,
            documentId: null,
            itemId: ordered.partId,
            postingDate: ordered.beforeCutover,
            quantity: 5,
            cost: 60,
            trackedEntityId: null,
            companyId: ordered.companyId
          }),
          createdAt: tiedTimestamp
        },
        {
          ...buildCostLedgerRow({
            entryType: "Purchase",
            documentType: null,
            documentId: null,
            itemId: ordered.partId,
            postingDate: ordered.beforeCutover,
            quantity: 5,
            cost: 40,
            trackedEntityId: null,
            companyId: ordered.companyId
          }),
          createdAt: tiedTimestamp
        }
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
        {
          ...buildCostLedgerRow({
            entryType: "Positive Adjmt.",
            documentType: null,
            documentId: null,
            itemId: serialItemId,
            postingDate: f.beforeCutover,
            quantity: 1,
            cost: 100,
            trackedEntityId: sn1Id,
            companyId: f.companyId
          }),
          createdAt: `${f.beforeCutover}T08:00:00.000Z`
        },
        {
          ...buildCostLedgerRow({
            entryType: "Positive Adjmt.",
            documentType: null,
            documentId: null,
            itemId: serialItemId,
            postingDate: f.beforeCutover,
            quantity: 1,
            cost: 250,
            trackedEntityId: sn2Id,
            companyId: f.companyId
          }),
          createdAt: `${f.beforeCutover}T08:05:00.000Z`
        }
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

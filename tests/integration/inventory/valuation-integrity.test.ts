// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { saveOpeningTrialBalance } from "@carbon/database/accounting-cutover-reads";
import { datetime } from "@carbon/utils/datetime";
import { parseDate } from "@internationalized/date";
import {
  createUnbookedCompany,
  glBalance,
  receiveFiveParts,
  shipFiveParts
} from "@tests/helpers/accounting-activation";
import {
  type Company,
  seedBatch,
  stampCutover,
  USER
} from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { handlesOf } from "@tests/helpers/handles";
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
  inventoryReconciliationDescription
} from "~/modules/inventory/inventory.service";
import {
  closeJob as closeJobOp,
  completeJob as completeJobOp
} from "~/modules/production/production.server";
import { invokePosting } from "~/modules/shared/shared.service";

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
  // cumulative, leaving 5 received units with no output cost layer.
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
    await seedStandardCostJob(f, unitPrice, 10);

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

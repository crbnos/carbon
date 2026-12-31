// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Period close integrity regressions: complete SQL counts past PostgREST's
// 1,000-row cap, exact balance tolerances and natural signs, fail-closed DB
// read errors, mandatory checks without task rows, skip override policy,
// cross-company isolation, and pre-lock preview input revalidation.

import { periodCloseTaskDefinitions } from "@carbon/database/seed-data";
import { createCompany, seedBatch, USER } from "@tests/helpers/company";
import { type Db, testId, withoutTriggers } from "@tests/helpers/database";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { JOURNAL_BALANCE_TOLERANCE } from "~/modules/accounting/accounting.models";
import {
  closeAccountingPeriod,
  computePeriodReadiness,
  countUnbalancedJournals,
  type PeriodRunPreview
} from "~/modules/accounting/accounting.service";

const PRIOR_START = "2026-05-01";
const PRIOR_END = "2026-05-31";
const PERIOD_START = "2026-06-01";
const PERIOD_END = "2026-06-30";
const NEXT_START = "2026-07-01";
const NEXT_END = "2026-07-31";

const EMPTY_PREVIEW: PeriodRunPreview = {
  revenue: { count: 0, amount: 0, error: null },
  lease: { count: 0, amount: 0, error: null },
  depreciation: { count: 0, amount: 0, error: null }
};

async function createLockedJunePeriod(
  db: Db,
  options: {
    taskKeys?: readonly string[];
  } = {}
) {
  const f = await createCompany(db);
  const priorPeriodId = `${f.prefix}-period-may`;
  const periodId = `${f.prefix}-period-jun`;
  const nextPeriodId = `${f.prefix}-period-jul`;

  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("companySettings")
      .set({ accountingCutoverDate: PRIOR_START })
      .where("id", "=", f.companyId)
      .execute();

    await trx
      .insertInto("accountingPeriod")
      .values([
        {
          id: priorPeriodId,
          startDate: PRIOR_START,
          endDate: PRIOR_END,
          fiscalYear: 2026,
          periodNumber: 5,
          status: "Inactive",
          closeStatus: "Closed",
          lockedAt: "2026-06-01T00:00:00Z",
          lockedBy: USER,
          closedAt: "2026-06-02T00:00:00Z",
          closedBy: USER,
          companyId: f.companyId,
          createdBy: USER
        },
        {
          id: periodId,
          startDate: PERIOD_START,
          endDate: PERIOD_END,
          fiscalYear: 2026,
          periodNumber: 6,
          status: "Active",
          closeStatus: "Locked",
          lockedAt: "2026-07-01T00:00:00Z",
          lockedBy: USER,
          companyId: f.companyId,
          createdBy: USER
        },
        {
          id: nextPeriodId,
          startDate: NEXT_START,
          endDate: NEXT_END,
          fiscalYear: 2026,
          periodNumber: 7,
          status: "Inactive",
          closeStatus: "Open",
          companyId: f.companyId,
          createdBy: USER
        }
      ])
      .execute();

    if (options.taskKeys && options.taskKeys.length > 0) {
      const selected = options.taskKeys.map((key) => {
        const def = periodCloseTaskDefinitions.find(
          (d) => d.autoCheckKey === key
        );
        if (!def) throw new Error(`Unknown seeded task key: ${key}`);
        return { ...def, companyId: f.companyId, createdBy: USER };
      });
      await trx
        .insertInto("periodCloseTaskDefinition")
        .values(selected)
        .execute();
    }
  });

  const closeArgs = {
    periodId,
    companyId: f.companyId,
    companyGroupId: f.groupId,
    userId: USER
  };

  return {
    ...f,
    priorPeriodId,
    periodId,
    nextPeriodId,
    closeArgs
  };
}

/** Verifies a refused close left no status transition, snapshot, or Done task. */
async function assertPeriodRemainedLocked(
  db: Db,
  companyId: string,
  periodId: string
) {
  expect(
    await db
      .selectFrom("accountingPeriod")
      .select(["closeStatus", "closedAt", "closedBy"])
      .where("companyId", "=", companyId)
      .where("id", "=", periodId)
      .executeTakeFirstOrThrow()
  ).toEqual({ closeStatus: "Locked", closedAt: null, closedBy: null });

  expect(
    await db
      .selectFrom("accountingPeriodBalance")
      .select("id")
      .where("companyId", "=", companyId)
      .where("accountingPeriodId", "=", periodId)
      .execute()
  ).toEqual([]);

  expect(
    await db
      .selectFrom("periodCloseTask")
      .select("id")
      .where("companyId", "=", companyId)
      .where("accountingPeriodId", "=", periodId)
      .where("status", "=", "Done")
      .execute()
  ).toEqual([]);
}

/** Bulk-inserts `count` balanced Posted journals into the target period using SQL. */
async function seedBalancedJournalsSql(
  f: Awaited<ReturnType<typeof createLockedJunePeriod>>,
  count: number,
  postingDate = "2026-06-15"
) {
  const batchTag = testId();
  await seedBatch(f, async (trx) => {
    await sql`
      WITH created AS (
        INSERT INTO "journal" (
          "id",
          "companyId",
          "journalEntryId",
          "postingDate",
          "status",
          "sourceType",
          "accountingPeriodId",
          "createdBy"
        )
        SELECT
          ${`${batchTag}-j-`} || g::text,
          ${f.companyId},
          ${`COVER-${batchTag}-`} || g::text,
          ${postingDate}::date,
          'Posted',
          'Manual',
          ${f.periodId},
          ${USER}
        FROM generate_series(1, ${count}) AS g
        RETURNING "id"
      )
      INSERT INTO "journalLine" (
        "companyId",
        "journalId",
        "journalLineReference",
        "quantity",
        "amount",
        "accountId"
      )
      SELECT
        ${f.companyId},
        c."id",
        c."id",
        1,
        v."amount",
        v."accountId"
      FROM created c
      CROSS JOIN (
        VALUES
          (1::numeric, ${f.account("bank")}),
          (-1::numeric, ${f.account("inventory")})
      ) AS v("amount", "accountId")
    `.execute(trx);
  });
  return {
    journalId: (index: number) => `${batchTag}-j-${index}`
  };
}

test.for([999, 1000, 1001])(
  "detects a lone unbalanced posted journal across %i journals and closes only after balancing",
  async (totalJournals, { db, client }) => {
    const f = await createLockedJunePeriod(db, { taskKeys: ["tb-balanced"] });
    const seeded = await seedBalancedJournalsSql(f, totalJournals);

    // At 1,001 journals, specifically target the row omitted from PostgREST's
    // unpaged 1,000-row response so the test proves SQL audits beyond page 1.
    let targetJournalId = seeded.journalId(totalJournals);
    if (totalJournals > 1000) {
      const page = await client
        .from("journalEntries")
        .select("id")
        .eq("companyId", f.companyId)
        .eq("status", "Posted")
        .gte("postingDate", PERIOD_START)
        .lte("postingDate", PERIOD_END);
      expect(page.error).toBeNull();
      expect(page.data).toHaveLength(1000);
      const pageIds = new Set(page.data!.map((row) => row.id));
      const omitted = (
        await db
          .selectFrom("journal")
          .select("id")
          .where("companyId", "=", f.companyId)
          .execute()
      ).filter((j) => !pageIds.has(j.id));
      expect(omitted).toHaveLength(1);
      targetJournalId = omitted[0]!.id;
    }

    await db
      .insertInto("journalLine")
      .values({
        companyId: f.companyId,
        journalId: targetJournalId,
        journalLineReference: `${targetJournalId}-drift`,
        quantity: 1,
        amount: 1,
        accountId: f.account("bank")
      })
      .execute();

    expect(
      await countUnbalancedJournals(db, f.companyId, PERIOD_START, PERIOD_END)
    ).toBe(1);

    const readiness = await computePeriodReadiness(
      client,
      db,
      f.companyId,
      PERIOD_START,
      PERIOD_END,
      EMPTY_PREVIEW
    );
    expect(
      readiness.checks.find((c) => c.autoCheckKey === "tb-balanced")
    ).toMatchObject({ failing: true, count: 1, severity: "Blocker" });

    const refused = await closeAccountingPeriod(
      client,
      db,
      f.closeArgs,
      async () => EMPTY_PREVIEW
    );
    expect(refused).toEqual({
      data: null,
      error: {
        message:
          '"Trial balance in balance for the period" has unresolved blocking issues'
      }
    });
    await assertPeriodRemainedLocked(db, f.companyId, f.periodId);

    // Balance the lone exception and confirm close now succeeds cleanly.
    await db
      .insertInto("journalLine")
      .values({
        companyId: f.companyId,
        journalId: targetJournalId,
        journalLineReference: `${targetJournalId}-offset`,
        quantity: 1,
        amount: 1,
        accountId: f.account("sales")
      })
      .execute();

    expect(
      await countUnbalancedJournals(db, f.companyId, PERIOD_START, PERIOD_END)
    ).toBe(0);

    const closed = await closeAccountingPeriod(
      client,
      db,
      f.closeArgs,
      async () => EMPTY_PREVIEW
    );
    expect(closed).toEqual({ data: { id: f.periodId }, error: null });
    expect(
      await db
        .selectFrom("accountingPeriod")
        .select("closeStatus")
        .where("companyId", "=", f.companyId)
        .where("id", "=", f.periodId)
        .executeTakeFirstOrThrow()
    ).toEqual({ closeStatus: "Closed" });
    expect(
      await db
        .selectFrom("periodCloseTask")
        .select("status")
        .where("companyId", "=", f.companyId)
        .where("accountingPeriodId", "=", f.periodId)
        .where("autoCheckKey", "=", "tb-balanced")
        .executeTakeFirstOrThrow()
    ).toEqual({ status: "Done" });
    expect(
      (
        await db
          .selectFrom("accountingPeriodBalance")
          .select("id")
          .where("companyId", "=", f.companyId)
          .where("accountingPeriodId", "=", f.periodId)
          .execute()
      ).length
    ).toBeGreaterThan(0);
  }
);

test("positive control: detects an unbalanced journal inside page 1 of 1,001 journals", async ({
  db,
  client
}) => {
  const f = await createLockedJunePeriod(db, { taskKeys: ["tb-balanced"] });
  await seedBalancedJournalsSql(f, 1001);

  const page = await client
    .from("journalEntries")
    .select("id")
    .eq("companyId", f.companyId)
    .eq("status", "Posted")
    .gte("postingDate", PERIOD_START)
    .lte("postingDate", PERIOD_END);
  expect(page.error).toBeNull();
  const visibleId = page.data![0]!.id!;

  await db
    .insertInto("journalLine")
    .values({
      companyId: f.companyId,
      journalId: visibleId,
      journalLineReference: `${visibleId}-visible-drift`,
      quantity: 1,
      amount: 1,
      accountId: f.account("bank")
    })
    .execute();

  expect(
    await countUnbalancedJournals(db, f.companyId, PERIOD_START, PERIOD_END)
  ).toBe(1);
  const refused = await closeAccountingPeriod(
    client,
    db,
    f.closeArgs,
    async () => EMPTY_PREVIEW
  );
  expect(refused.error?.message).toBe(
    '"Trial balance in balance for the period" has unresolved blocking issues'
  );
  await assertPeriodRemainedLocked(db, f.companyId, f.periodId);
});

test("audits 10,001 posted journals with an indexed query plan and blocks close on a lone exception", async ({
  db,
  client
}) => {
  const f = await createLockedJunePeriod(db, { taskKeys: ["tb-balanced"] });
  const seeded = await seedBalancedJournalsSql(f, 10_001);
  const lastId = seeded.journalId(10_001);

  await db
    .insertInto("journalLine")
    .values({
      companyId: f.companyId,
      journalId: lastId,
      journalLineReference: `${lastId}-drift`,
      quantity: 1,
      amount: 1,
      accountId: f.account("bank")
    })
    .execute();

  await sql`ANALYZE "journal", "journalLine"`.execute(db);
  // Prove the predicate is sargable over the company/date/status indexes
  // (when one company owns 100% of rows in a fresh test DB, Postgres may
  // legitimately pick a seq scan; disabling seqscan verifies index eligibility,
  // and EXPLAIN ANALYZE verifies execution speed on all 10,001 journals).
  const indexedPlanText = await db.transaction().execute(async (trx) => {
    await sql`SET LOCAL enable_seqscan = off`.execute(trx);
    const explain = await sql<{ "QUERY PLAN": unknown }>`
      EXPLAIN (FORMAT JSON)
      SELECT COUNT(*)::int AS exceptions
      FROM "journalEntries" j
      WHERE j."companyId" = ${f.companyId}
        AND j.status = 'Posted'
        AND j."postingDate" BETWEEN ${PERIOD_START}::date AND ${PERIOD_END}::date
        AND ABS(j."totalDebits" - j."totalCredits") > ${JOURNAL_BALANCE_TOLERANCE}::numeric
    `.execute(trx);
    return JSON.stringify(explain.rows[0]?.["QUERY PLAN"]);
  });
  expect(indexedPlanText).toMatch(
    /Index Scan|Bitmap Index Scan|Index Only Scan/
  );
  expect(indexedPlanText).toMatch(
    /journal_companyId_postingDate_idx|journal_status_idx/
  );

  const analyzed = await sql<{ "QUERY PLAN": { "Execution Time": number }[] }>`
    EXPLAIN (ANALYZE, FORMAT JSON)
    SELECT COUNT(*)::int AS exceptions
    FROM "journalEntries" j
    WHERE j."companyId" = ${f.companyId}
      AND j.status = 'Posted'
      AND j."postingDate" BETWEEN ${PERIOD_START}::date AND ${PERIOD_END}::date
      AND ABS(j."totalDebits" - j."totalCredits") > ${JOURNAL_BALANCE_TOLERANCE}::numeric
  `.execute(db);
  expect(
    analyzed.rows[0]?.["QUERY PLAN"]?.[0]?.["Execution Time"]
  ).toBeLessThan(5000);

  expect(
    await countUnbalancedJournals(db, f.companyId, PERIOD_START, PERIOD_END)
  ).toBe(1);
  const refused = await closeAccountingPeriod(
    client,
    db,
    f.closeArgs,
    async () => EMPTY_PREVIEW
  );
  expect(refused.error?.message).toBe(
    '"Trial balance in balance for the period" has unresolved blocking issues'
  );
  await assertPeriodRemainedLocked(db, f.companyId, f.periodId);
});

test("blocks accumulated period differences even when each journal meets the tolerance", async ({
  db,
  client
}) => {
  const f = await createLockedJunePeriod(db, { taskKeys: ["tb-balanced"] });
  const batch = await seedBalancedJournalsSql(f, 20);
  await db
    .insertInto("journalLine")
    .values(
      Array.from({ length: 20 }, (_, i) => ({
        companyId: f.companyId,
        journalId: batch.journalId(i + 1),
        journalLineReference: `drift-${i}`,
        accountId: f.account("bank"),
        quantity: 1,
        amount: JOURNAL_BALANCE_TOLERANCE
      }))
    )
    .execute();
  const refused = await closeAccountingPeriod(
    client,
    db,
    f.closeArgs,
    async () => EMPTY_PREVIEW
  );
  expect(refused.error?.message).toContain(
    "Trial balance in balance for the period"
  );
  await assertPeriodRemainedLocked(db, f.companyId, f.periodId);
});

test("checks the ledger including Reversed journals, natural signs, inclusive dates and the exact balance tolerance", async ({
  db,
  client
}) => {
  const f = await createLockedJunePeriod(db, { taskKeys: ["tb-balanced"] });

  const insertJournal = async (spec: {
    key: string;
    postingDate: string;
    status: "Posted" | "Draft" | "Provisional" | "Superseded" | "Reversed";
    periodId?: string | null;
    lines: { account: Parameters<typeof f.account>[0]; amount: number }[];
  }) => {
    let journalId = "";
    await seedBatch(f, async (trx) => {
      const journal = await trx
        .insertInto("journal")
        .values({
          companyId: f.companyId,
          journalEntryId: spec.key,
          postingDate: spec.postingDate,
          status: spec.status,
          sourceType: "Manual",
          accountingPeriodId:
            spec.periodId === undefined ? f.periodId : spec.periodId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      journalId = journal.id;
      await trx
        .insertInto("journalLine")
        .values(
          spec.lines.map((line, i) => ({
            companyId: f.companyId,
            journalId: journal.id,
            journalLineReference: `${spec.key}-${i}`,
            quantity: 1,
            amount: line.amount,
            accountId: f.account(line.account)
          }))
        )
        .execute();
    });
    return journalId;
  };

  // Within tolerance (exact 0.001) across natural account signs:
  // Asset +100.001 (debit) vs Revenue +100 (credit) => drift 0.001 <= 0.001.
  await insertJournal({
    key: "TOL-OK-DEBIT",
    postingDate: PERIOD_START,
    status: "Posted",
    lines: [
      { account: "bank", amount: 100.001 },
      { account: "sales", amount: 100 }
    ]
  });
  // Expense +50 (debit) vs Liability +50.001 (credit) => drift 0.001 <= 0.001.
  await insertJournal({
    key: "TOL-OK-CREDIT",
    postingDate: PERIOD_END,
    status: "Posted",
    lines: [
      { account: "cogs", amount: 50 },
      { account: "payables", amount: 50.001 }
    ]
  });
  // Negative Equity -25 (debit) vs Negative Asset -25.001 (credit) => drift 0.001.
  await insertJournal({
    key: "TOL-OK-NEG",
    postingDate: "2026-06-15",
    status: "Posted",
    lines: [
      { account: "retained-earnings", amount: -25 },
      { account: "bank", amount: -25.001 }
    ]
  });

  // Unbalanced outside the inclusive window (May 31 and July 1) must not count.
  // May is already Closed so seed the prior-period row with triggers paused.
  await withoutTriggers(db, async (trx) => {
    const priorJournal = await trx
      .insertInto("journal")
      .values({
        companyId: f.companyId,
        journalEntryId: "OUTSIDE-BEFORE",
        postingDate: PRIOR_END,
        status: "Posted",
        sourceType: "Manual",
        accountingPeriodId: f.priorPeriodId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("journalLine")
      .values({
        companyId: f.companyId,
        journalId: priorJournal.id,
        journalLineReference: "OUTSIDE-BEFORE-0",
        quantity: 1,
        amount: 5,
        accountId: f.account("bank")
      })
      .execute();
  });
  await insertJournal({
    key: "OUTSIDE-AFTER",
    postingDate: NEXT_START,
    status: "Posted",
    periodId: f.nextPeriodId,
    lines: [{ account: "bank", amount: 5 }]
  });

  for (const status of ["Provisional", "Superseded"] as const) {
    await insertJournal({
      key: `STATUS-${status}`,
      postingDate: "2026-06-15",
      status,
      periodId: null,
      lines: [{ account: "bank", amount: 9 }]
    });
  }

  expect(
    await countUnbalancedJournals(db, f.companyId, PERIOD_START, PERIOD_END)
  ).toBe(0);

  const original = await insertJournal({
    key: "REV-ORIGINAL",
    postingDate: PERIOD_START,
    status: "Reversed",
    lines: [{ account: "bank", amount: 9 }]
  });
  expect(
    await countUnbalancedJournals(db, f.companyId, PERIOD_START, PERIOD_END)
  ).toBe(1);
  const blocked = await closeAccountingPeriod(
    client,
    db,
    f.closeArgs,
    async () => EMPTY_PREVIEW
  );
  expect(blocked.error?.message).toContain(
    "Trial balance in balance for the period"
  );
  await assertPeriodRemainedLocked(db, f.companyId, f.periodId);
  await db
    .insertInto("journalLine")
    .values({
      companyId: f.companyId,
      journalId: original,
      journalLineReference: "REV-CREDIT",
      accountId: f.account("sales"),
      quantity: 1,
      amount: 9
    })
    .execute();
  await insertJournal({
    key: "REV-OFFSET",
    postingDate: PERIOD_END,
    status: "Posted",
    lines: [
      { account: "bank", amount: -9 },
      { account: "sales", amount: -9 }
    ]
  });

  // Just over tolerance (0.00101) on BOTH boundary days (first day in and last day in):
  const overDebit = await insertJournal({
    key: "TOL-FAIL-START",
    postingDate: PERIOD_START,
    status: "Posted",
    lines: [
      { account: "bank", amount: 100.00101 },
      { account: "sales", amount: 100 }
    ]
  });
  const overCredit = await insertJournal({
    key: "TOL-FAIL-END",
    postingDate: PERIOD_END,
    status: "Posted",
    lines: [
      { account: "cogs", amount: 100 },
      { account: "payables", amount: 100.00101 }
    ]
  });

  expect(
    await countUnbalancedJournals(db, f.companyId, PERIOD_START, PERIOD_END)
  ).toBe(2);

  const refused = await closeAccountingPeriod(
    client,
    db,
    f.closeArgs,
    async () => EMPTY_PREVIEW
  );
  expect(refused.error?.message).toBe(
    '"Trial balance in balance for the period" has unresolved blocking issues'
  );
  await assertPeriodRemainedLocked(db, f.companyId, f.periodId);

  // Balance the two 0.00101 exceptions; the exact 0.001 journals remain and close succeeds.
  await db
    .insertInto("journalLine")
    .values([
      {
        companyId: f.companyId,
        journalId: overDebit,
        journalLineReference: "TOL-FAIL-START-FIX",
        quantity: 1,
        amount: 0.00101,
        accountId: f.account("sales")
      },
      {
        companyId: f.companyId,
        journalId: overCredit,
        journalLineReference: "TOL-FAIL-END-FIX",
        quantity: 1,
        amount: 0.00101,
        accountId: f.account("cogs")
      }
    ])
    .execute();

  expect(
    await countUnbalancedJournals(db, f.companyId, PERIOD_START, PERIOD_END)
  ).toBe(0);
  expect(
    await closeAccountingPeriod(
      client,
      db,
      f.closeArgs,
      async () => EMPTY_PREVIEW
    )
  ).toEqual({ data: { id: f.periodId }, error: null });
});

test.for([
  "journalEntries",
  "receipt",
  "shipment",
  "salesInvoice",
  "purchaseInvoice",
  "payment",
  "memo",
  "journal",
  "depreciationRun",
  "depreciationRunLine",
  "intercompanyTransaction"
])(
  "refuses to close and leaves period Locked when reading %s fails",
  async (table, { db, client }) => {
    const f = await createLockedJunePeriod(db, {
      taskKeys: [
        "tb-balanced",
        "pending-postings",
        "draft-journals",
        "draft-depreciation",
        "unmatched-ic"
      ]
    });

    try {
      await sql`CREATE TEMP VIEW ${sql.id(table)} AS
        SELECT * FROM ${sql.id("public", table)} WHERE 1 / 0 = 0`.execute(db);

      await expect(
        computePeriodReadiness(
          client,
          db,
          f.companyId,
          PERIOD_START,
          PERIOD_END,
          EMPTY_PREVIEW
        )
      ).rejects.toThrow();

      const result = await closeAccountingPeriod(
        client,
        db,
        f.closeArgs,
        async () => EMPTY_PREVIEW
      );
      expect(result).toEqual({
        data: null,
        error: { message: expect.any(String) }
      });
      expect(result.error!.message.length).toBeGreaterThan(0);
    } finally {
      await sql`DROP VIEW IF EXISTS ${sql.id("pg_temp", table)}`.execute(db);
    }

    await assertPeriodRemainedLocked(db, f.companyId, f.periodId);
  }
);

test("audits all draft depreciation lines past 1,000 rows and separates exact operational counts from bounded detail lists", async ({
  db,
  client
}) => {
  const f = await createLockedJunePeriod(db, {
    taskKeys: ["pending-postings", "draft-depreciation"]
  });

  await seedBatch(f, async (trx) => {
    const assetClassId = `${f.prefix}-class`;
    await trx
      .insertInto("fixedAssetClass")
      .values({
        id: assetClassId,
        name: "Equipment",
        assetAccountId: f.account("bank"),
        accumulatedDepreciationAccountId: f.account("inventory"),
        depreciationExpenseAccountId: f.account("cogs"),
        writeOffAccountId: f.account("cogs"),
        writeDownAccountId: f.account("cogs"),
        gainOnDisposalAccountId: f.account("sales"),
        lossOnDisposalAccountId: f.account("cogs"),
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();

    const runId = `${f.prefix}-dep-run`;
    await trx
      .insertInto("depreciationRun")
      .values({
        id: runId,
        depreciationRunId: "DR-000001",
        periodEnd: PERIOD_END,
        status: "Draft",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();

    // Seed 1,005 fixed assets and 1,005 draft depreciation lines ($1 each).
    await sql`
      WITH assets AS (
        INSERT INTO "fixedAsset" (
          "id",
          "fixedAssetId",
          "name",
          "fixedAssetClassId",
          "status",
          "depreciationMethod",
          "usefulLifeMonths",
          "residualValuePercent",
          "acquisitionCost",
          "acquisitionDate",
          "depreciationStartDate",
          "accumulatedDepreciation",
          "companyId",
          "createdBy"
        )
        SELECT
          ${`${f.prefix}-fa-`} || g::text,
          ${`FA-`} || g::text,
          ${`Asset `} || g::text,
          ${assetClassId},
          'Active',
          'Straight Line',
          60,
          0,
          1000,
          ${PRIOR_START}::date,
          ${PRIOR_START}::date,
          0,
          ${f.companyId},
          ${USER}
        FROM generate_series(1, 1005) AS g
        RETURNING "id"
      )
      INSERT INTO "depreciationRunLine" (
        "companyId",
        "depreciationRunId",
        "fixedAssetId",
        "amount",
        "periodEnd"
      )
      SELECT
        ${f.companyId},
        ${runId},
        a."id",
        1::numeric,
        ${PERIOD_END}::date
      FROM assets a
    `.execute(trx);

    // Seed 30 Draft receipts in June: exact count must be 30 while details cap at 25.
    await trx
      .insertInto("receipt")
      .values(
        Array.from({ length: 30 }, (_, idx) => ({
          id: `${f.prefix}-rcpt-${String(idx).padStart(2, "0")}`,
          receiptId: `RCV-${String(idx + 1).padStart(4, "0")}`,
          status: "Draft" as const,
          postingDate: "2026-06-15",
          companyId: f.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });

  const readiness = await computePeriodReadiness(
    client,
    db,
    f.companyId,
    PERIOD_START,
    PERIOD_END,
    EMPTY_PREVIEW
  );

  expect(
    readiness.checks.find((c) => c.autoCheckKey === "draft-depreciation")
  ).toMatchObject({
    failing: true,
    count: 1,
    amount: 1005
  });

  const pendingCheck = readiness.checks.find(
    (c) => c.autoCheckKey === "pending-postings"
  );
  expect(pendingCheck).toMatchObject({
    failing: true,
    count: 30,
    severity: "Blocker"
  });
  expect(pendingCheck?.documents).toHaveLength(25);
});

test("enforces mandatory Blocker checks even when task rows disappear and enforces the skip override policy", async ({
  db,
  client
}) => {
  // No periodCloseTaskDefinition rows seeded at all.
  const f = await createLockedJunePeriod(db);

  const unbalanced = await db
    .insertInto("journal")
    .values({
      companyId: f.companyId,
      journalEntryId: "MISSING-TASK-UNBALANCED",
      postingDate: "2026-06-15",
      status: "Posted",
      sourceType: "Manual",
      accountingPeriodId: f.periodId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await db
    .insertInto("journalLine")
    .values({
      companyId: f.companyId,
      journalId: unbalanced.id,
      journalLineReference: unbalanced.id,
      quantity: 1,
      amount: 10,
      accountId: f.account("bank")
    })
    .execute();

  const refusedMissingTask = await closeAccountingPeriod(
    client,
    db,
    f.closeArgs,
    async () => EMPTY_PREVIEW
  );
  expect(refusedMissingTask).toEqual({
    data: null,
    error: {
      message:
        '"Journal entries or period totals with unequal debits and credits" has unresolved blocking issues'
    }
  });
  await assertPeriodRemainedLocked(db, f.companyId, f.periodId);

  // Even an explicit DB row marking the Blocker task Skipped with a reason must fail closed.
  const skippedBlockerTask = await db
    .insertInto("periodCloseTask")
    .values({
      companyId: f.companyId,
      accountingPeriodId: f.periodId,
      name: "Trial balance in balance for the period",
      taskType: "Auto",
      autoCheckKey: "tb-balanced",
      sortOrder: 1,
      required: true,
      severity: "Blocker",
      status: "Skipped",
      skippedReason: "Unauthorized attempt to skip Blocker",
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  const refusedSkippedBlocker = await closeAccountingPeriod(
    client,
    db,
    f.closeArgs,
    async () => EMPTY_PREVIEW
  );
  expect(refusedSkippedBlocker.error?.message).toBe(
    '"Trial balance in balance for the period" has unresolved blocking issues'
  );
  await assertPeriodRemainedLocked(db, f.companyId, f.periodId);

  // Balance the journal and remove the Blocker skip row; now verify pending receipt without task row.
  await db
    .insertInto("journalLine")
    .values({
      companyId: f.companyId,
      journalId: unbalanced.id,
      journalLineReference: `${unbalanced.id}-fix`,
      quantity: 1,
      amount: 10,
      accountId: f.account("sales")
    })
    .execute();
  await db
    .deleteFrom("periodCloseTask")
    .where("id", "=", skippedBlockerTask.id)
    .where("companyId", "=", f.companyId)
    .execute();

  const draftReceipt = await db
    .insertInto("receipt")
    .values({
      id: `${f.prefix}-unposted-rcpt`,
      receiptId: "RCV-BLOCK-1",
      status: "Draft",
      postingDate: "2026-06-15",
      companyId: f.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  const refusedMissingPendingTask = await closeAccountingPeriod(
    client,
    db,
    f.closeArgs,
    async () => EMPTY_PREVIEW
  );
  expect(refusedMissingPendingTask.error?.message).toBe(
    '"Un-posted operational documents that would post into this period" has unresolved blocking issues'
  );
  await assertPeriodRemainedLocked(db, f.companyId, f.periodId);

  // Clear the Draft receipt and verify Warning skip policy (reason required).
  await db
    .deleteFrom("receipt")
    .where("id", "=", draftReceipt.id)
    .where("companyId", "=", f.companyId)
    .execute();

  const partner = await createCompany(db);
  await db
    .updateTable("company")
    .set({ companyGroupId: f.groupId })
    .where("id", "=", partner.companyId)
    .execute();
  const icLine = await db
    .selectFrom("journalLine")
    .select("id")
    .where("companyId", "=", f.companyId)
    .where("journalId", "=", unbalanced.id)
    .executeTakeFirstOrThrow();
  await db
    .insertInto("intercompanyTransaction")
    .values({
      companyGroupId: f.groupId,
      sourceCompanyId: f.companyId,
      targetCompanyId: partner.companyId,
      sourceJournalLineId: icLine.id,
      amount: 10,
      currencyCode: "USD",
      status: "Unmatched"
    })
    .execute();

  const warningTask = await db
    .insertInto("periodCloseTask")
    .values({
      companyId: f.companyId,
      accountingPeriodId: f.periodId,
      name: "Match & eliminate intercompany transactions",
      taskType: "Auto",
      autoCheckKey: "unmatched-ic",
      sortOrder: 2,
      required: true,
      severity: "Warning",
      status: "Skipped",
      skippedReason: null,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();

  // Skipped Warning without reason fails closed.
  const refusedNoReason = await closeAccountingPeriod(
    client,
    db,
    f.closeArgs,
    async () => EMPTY_PREVIEW
  );
  expect(refusedNoReason.error?.message).toBe(
    'Task "Match & eliminate intercompany transactions" is not complete'
  );
  await assertPeriodRemainedLocked(db, f.companyId, f.periodId);

  // Supplying an explicit skippedReason satisfies Carbon's approved skip policy.
  await db
    .updateTable("periodCloseTask")
    .set({ skippedReason: "Controller approved timing carryforward" })
    .where("id", "=", warningTask.id)
    .where("companyId", "=", f.companyId)
    .execute();

  expect(
    await closeAccountingPeriod(
      client,
      db,
      f.closeArgs,
      async () => EMPTY_PREVIEW
    )
  ).toEqual({ data: { id: f.periodId }, error: null });
});

test("isolates period close checks strictly by companyId", async ({
  db,
  client
}) => {
  const cleanCompany = await createLockedJunePeriod(db, {
    taskKeys: [
      "tb-balanced",
      "pending-postings",
      "draft-journals",
      "draft-depreciation",
      "unmatched-ic"
    ]
  });
  const dirtyCompany = await createLockedJunePeriod(db);
  const thirdCompany = await createLockedJunePeriod(db);

  // Populate every failure mode in dirtyCompany for the exact same June period.
  await seedBatch(dirtyCompany, async (trx) => {
    const unbalanced = await trx
      .insertInto("journal")
      .values({
        companyId: dirtyCompany.companyId,
        journalEntryId: "OTHER-UNBALANCED",
        postingDate: "2026-06-15",
        status: "Posted",
        sourceType: "Manual",
        accountingPeriodId: dirtyCompany.periodId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const unbalancedLine = await trx
      .insertInto("journalLine")
      .values({
        companyId: dirtyCompany.companyId,
        journalId: unbalanced.id,
        journalLineReference: unbalanced.id,
        quantity: 1,
        amount: 50,
        accountId: dirtyCompany.account("bank")
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("journal")
      .values({
        companyId: dirtyCompany.companyId,
        journalEntryId: "OTHER-DRAFT",
        postingDate: "2026-06-15",
        status: "Draft",
        sourceType: "Manual",
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("receipt")
      .values({
        id: `${dirtyCompany.prefix}-rcpt`,
        receiptId: "OTHER-RCV-1",
        status: "Draft",
        postingDate: "2026-06-15",
        companyId: dirtyCompany.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("depreciationRun")
      .values({
        id: `${dirtyCompany.prefix}-dep`,
        depreciationRunId: "OTHER-DR-1",
        periodEnd: PERIOD_END,
        status: "Draft",
        companyId: dirtyCompany.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("company")
      .set({ companyGroupId: dirtyCompany.groupId })
      .where("id", "=", thirdCompany.companyId)
      .execute();
    await trx
      .insertInto("intercompanyTransaction")
      .values({
        companyGroupId: dirtyCompany.groupId,
        sourceCompanyId: dirtyCompany.companyId,
        targetCompanyId: thirdCompany.companyId,
        sourceJournalLineId: unbalancedLine.id,
        amount: 50,
        currencyCode: "USD",
        status: "Unmatched"
      })
      .execute();
  });

  expect(
    await countUnbalancedJournals(
      db,
      cleanCompany.companyId,
      PERIOD_START,
      PERIOD_END
    )
  ).toBe(0);
  expect(
    await closeAccountingPeriod(
      client,
      db,
      cleanCompany.closeArgs,
      async () => EMPTY_PREVIEW
    )
  ).toEqual({ data: { id: cleanCompany.periodId }, error: null });
});

test("rejects close when pre-lock preview evidence changes before acquiring close locks", async ({
  db,
  client,
  connect
}) => {
  const f = await createLockedJunePeriod(db, {
    taskKeys: ["unposted-revenue-schedules", "tb-balanced"]
  });
  const other = await connect();

  const refused = await closeAccountingPeriod(
    client,
    db,
    f.closeArgs,
    async () => {
      // Simulate a concurrent revenue schedule row committing while the
      // speculative pre-lock preview runs, before close acquires its locks.
      await other
        .insertInto("revenueRecognitionSchedule")
        .values({
          type: "Accrual",
          status: "Planned",
          periodStart: PERIOD_START,
          periodEnd: PERIOD_END,
          scheduledDate: PERIOD_END,
          amount: 250,
          debitAccountId: f.account("receivables"),
          creditAccountId: f.account("sales"),
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      return EMPTY_PREVIEW;
    }
  );

  expect(refused).toEqual({
    data: null,
    error: {
      message: expect.stringMatching(/preview evidence changed/i)
    }
  });
  await assertPeriodRemainedLocked(db, f.companyId, f.periodId);
});

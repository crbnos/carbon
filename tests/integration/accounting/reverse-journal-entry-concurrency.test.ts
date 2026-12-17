// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { seedBatch } from "@tests/helpers/company";
import {
  type InvoicedCompany,
  createInvoicedCompany
} from "@tests/helpers/payment";
import { backendPid } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { reverseJournalEntry } from "~/modules/accounting/accounting.service";

/** Waits until `count` connections are queued behind `blockerPid`, directly or
 *  behind another waiter (a second row-lock waiter queues on the first). */
async function waitForBlockedConnections(
  db: Kysely<KyselyDatabase>,
  blockerPid: number,
  count: number
) {
  const deadline = performance.now() + 15_000;
  while (performance.now() < deadline) {
    const { rows } = await sql<{ blocked: number }>`
      WITH RECURSIVE waiting AS (
        SELECT ${blockerPid}::int AS pid
        UNION
        SELECT a.pid FROM pg_stat_activity a, waiting w
        WHERE w.pid = ANY(pg_blocking_pids(a.pid))
      )
      SELECT count(*)::int - 1 AS blocked FROM waiting
    `.execute(db);
    if ((rows[0]?.blocked ?? 0) >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Expected ${count} connections to wait for the held lock`);
}

/** The company's Posted journal: two lines of 100. */
function originalJournal(f: InvoicedCompany) {
  return f.db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", f.companyId)
    .where("journalEntryId", "=", "TEST-ORIGINAL")
    .executeTakeFirstOrThrow();
}

/** A reversal posts on the company's today, in its open period. */
async function openTodaysPeriod(f: InvoicedCompany): Promise<string> {
  const {
    rows: [period]
  } = await sql<{ id: string }>`
    INSERT INTO "accountingPeriod"
      ("startDate", "endDate", status, "closeStatus", "companyId", "createdBy")
    SELECT date_trunc('month', today)::date,
           (date_trunc('month', today) + interval '1 month - 1 day')::date,
           'Active', 'Open', ${f.companyId}, 'system'
    FROM (SELECT (now() AT TIME ZONE 'America/New_York')::date AS today) t
    RETURNING id
  `.execute(f.db);
  return period!.id;
}

test("two reversals of one posted journal at once write one reversal", async ({
  client,
  connect,
  db
}) => {
  const company = await createInvoicedCompany(db);
  const blocker = await connect();
  const first = await connect();
  const second = await connect();
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let holding: Promise<void> | undefined;
  try {
    const original = await originalJournal(company);
    await openTodaysPeriod(company);
    const blockerPid = await backendPid(blocker);

    // Hold the journal so both reversals have read it before either writes.
    let held!: () => void;
    const isHeld = new Promise<void>((resolve) => {
      held = resolve;
    });
    holding = blocker.transaction().execute(async (trx) => {
      await trx
        .selectFrom("journal")
        .select("id")
        .where("id", "=", original.id)
        .forUpdate()
        .executeTakeFirstOrThrow();
      held();
      await released;
    });
    await isHeld;

    // The reversals run with the triggers a request runs with.
    for (const conn of [first, second]) {
      await sql`SELECT set_config('app.sync_in_progress', 'false', false)`.execute(
        conn
      );
    }
    const args = { companyId: company.companyId, userId: "system" };
    const reversals = [first, second].map((conn) =>
      reverseJournalEntry(client, conn, original.id, args)
    );
    await waitForBlockedConnections(db, blockerPid, 2);
    release();
    await holding;
    const results = await Promise.all(reversals);

    expect(results.filter((result) => result.error === null)).toHaveLength(1);
    // One reversal, netting the original's two lines of 100.
    const written = await db
      .selectFrom("journal as j")
      .innerJoin("journalLine as l", "l.journalId", "j.id")
      .select(["j.status", "l.amount"])
      .where("j.companyId", "=", company.companyId)
      .where("j.reversalOfId", "=", original.id)
      .execute();
    expect(
      written.map((row) => ({ ...row, amount: Number(row.amount) }))
    ).toEqual([
      { status: "Posted", amount: -100 },
      { status: "Posted", amount: -100 }
    ]);
    expect(
      await db
        .selectFrom("journal")
        .select("status")
        .where("id", "=", original.id)
        .executeTakeFirstOrThrow()
    ).toEqual({ status: "Reversed" });
  } finally {
    // A failed wait must not leave the journal locked past the test.
    release();
    await holding?.catch(() => undefined);
  }
});

test("a reversal copies each line's dimensions onto the line that negates it", async ({
  client,
  db
}) => {
  const company = await createInvoicedCompany(db);
  const dimensionId = `${company.companyId}-cost-center-dimension`;
  const costCenterId = `${company.companyId}-cost-center`;
  const original = await originalJournal(company);
  await openTodaysPeriod(company);
  const lines = await db
    .selectFrom("journalLine")
    .select(["id", "accountId"])
    .where("journalId", "=", original.id)
    .execute();
  await seedBatch({ db }, async (trx) => {
    await trx
      .insertInto("dimension")
      .values({
        id: dimensionId,
        name: "Cost Center",
        entityType: "CostCenter",
        companyGroupId: company.groupId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("costCenter")
      .values({
        id: costCenterId,
        name: "Reversal test",
        companyId: company.companyId,
        createdBy: "system"
      })
      .execute();
    // Only the receivable line carries the cost center.
    const tagged = lines.find(
      (line) => line.accountId === company.account("control")
    )!;
    await trx
      .insertInto("journalLineDimension")
      .values({
        journalLineId: tagged.id,
        dimensionId,
        valueId: costCenterId,
        companyId: company.companyId
      })
      .execute();
  });

  const result = await reverseJournalEntry(client, db, original.id, {
    companyId: company.companyId,
    userId: "system"
  });
  expect(result.error).toBeNull();

  const reversed = await db
    .selectFrom("journalLine as l")
    .leftJoin("journalLineDimension as d", "d.journalLineId", "l.id")
    .select(["l.accountId", "l.amount", "d.dimensionId", "d.valueId"])
    .where("l.journalId", "=", result.data!.id)
    .orderBy("l.accountId")
    .execute();
  expect(
    reversed.map((row) => ({ ...row, amount: Number(row.amount) }))
  ).toEqual(
    [
      {
        accountId: company.account("control"),
        amount: -100,
        dimensionId,
        valueId: costCenterId
      },
      {
        accountId: company.account("sales"),
        amount: -100,
        dimensionId: null,
        valueId: null
      }
    ].sort((a, b) => a.accountId.localeCompare(b.accountId))
  );
});

test("a reversal waiting on a period close is refused when the close commits", async ({
  client,
  connect,
  db
}) => {
  const company = await createInvoicedCompany(db);
  const closer = await connect();
  const reverser = await connect();
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let closing: Promise<void> | undefined;
  try {
    const original = await originalJournal(company);
    const periodId = await openTodaysPeriod(company);
    const closerPid = await backendPid(closer);

    // A close in flight: closeAccountingPeriod holds the period FOR NO KEY
    // UPDATE until it commits the period as Closed.
    let held!: () => void;
    const isHeld = new Promise<void>((resolve) => {
      held = resolve;
    });
    closing = closer.transaction().execute(async (trx) => {
      await trx
        .selectFrom("accountingPeriod")
        .select("id")
        .where("id", "=", periodId)
        .forNoKeyUpdate()
        .executeTakeFirstOrThrow();
      held();
      await released;
      await trx
        .updateTable("accountingPeriod")
        .set({
          closeStatus: "Closed",
          closedAt: sql`now()`,
          closedBy: "system"
        })
        .where("id", "=", periodId)
        .execute();
    });
    await isHeld;

    // The reversal resolves the still-Open period, then waits on it.
    await sql`SELECT set_config('app.sync_in_progress', 'false', false)`.execute(
      reverser
    );
    const reversal = reverseJournalEntry(client, reverser, original.id, {
      companyId: company.companyId,
      userId: "system"
    });
    await waitForBlockedConnections(db, closerPid, 1);
    release();
    await closing;
    const result = await reversal;

    expect(result.error).toMatchObject({
      message: "Accounting period is closed. Reopen it before posting."
    });
    expect(
      await db
        .selectFrom("journal")
        .select(["status", "reversedById"])
        .where("id", "=", original.id)
        .executeTakeFirstOrThrow()
    ).toEqual({ status: "Posted", reversedById: null });
    expect(
      await db
        .selectFrom("journal")
        .select("id")
        .where("companyId", "=", company.companyId)
        .where("reversalOfId", "=", original.id)
        .execute()
    ).toEqual([]);
  } finally {
    // A failed wait must not leave the period locked past the test.
    release();
    await closing?.catch(() => undefined);
  }
});

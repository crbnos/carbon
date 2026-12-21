// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { handlesOf } from "@tests/helpers/handles";
import {
  type InvoicedCompany,
  createInvoicedCompany
} from "@tests/helpers/payment";
import { backendPid } from "@tests/helpers/row-lock-race";
import { holdInDraftRun } from "@tests/helpers/run";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  lockRecognitionProposals,
  previewRevenueRecognitionRun,
  proposeRevenueRecognitionRunInput,
  proposeRevenueRecognitionRun,
  recalculateRevenueRecognitionRun
} from "~/modules/accounting/accounting.service";
import { invokePosting } from "~/modules/shared/shared.service";

/** Planned deferral rows on the fixture's invoice line, keyed by suffix. */
async function deferrals<K extends string>(
  f: InvoicedCompany,
  rows: {
    key: K;
    scheduledDate: string;
    amount: number;
    rentalAgreementLineId?: string;
  }[]
): Promise<Record<K, string>> {
  const line = await f.db
    .selectFrom("salesInvoiceLine")
    .select("id")
    .where("invoiceId", "=", f.invoiceId)
    .executeTakeFirstOrThrow();
  await f.db
    .insertInto("revenueRecognitionSchedule")
    .values(
      rows.map((row) => ({
        id: `${f.companyId}-${row.key}`,
        type: "Deferral" as const,
        status: "Planned" as const,
        salesInvoiceLineId: line.id,
        rentalAgreementLineId: row.rentalAgreementLineId ?? null,
        periodStart: `${row.scheduledDate.slice(0, 8)}01`,
        periodEnd: row.scheduledDate,
        scheduledDate: row.scheduledDate,
        amount: row.amount,
        debitAccountId: f.account("control"),
        creditAccountId: f.account("sales"),
        companyId: f.companyId,
        createdBy: "system"
      }))
    )
    .execute();
  return Object.fromEntries(
    rows.map((row) => [row.key, `${f.companyId}-${row.key}`])
  ) as Record<K, string>;
}

async function runLines(f: InvoicedCompany, runId: string) {
  return f.db
    .selectFrom("revenueRecognitionRunLine as l")
    .innerJoin("revenueRecognitionSchedule as s", "s.runLineId", "l.id")
    .select(["l.scheduleId", "l.amount"])
    .where("l.runId", "=", runId)
    .where("l.companyId", "=", f.companyId)
    .orderBy("l.scheduleId")
    .execute();
}

async function recalculate(f: InvoicedCompany, runId: string) {
  const result = await invokePosting(
    handlesOf({
      db: f.db,
      companyId: f.companyId,
      userId: "system"
    }),
    "recalculate-revenue-recognition-run",
    { runId },
    recalculateRevenueRecognitionRun
  );
  if (result.error) throw result.error;
  return result.data;
}

test("recalculating a Draft claims the rows that fell due after it was proposed, keeping its number", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);

  const ids = await deferrals(company, [
    { key: "sep-15", scheduledDate: "2026-09-15", amount: 100 }
  ]);
  const runId = await holdInDraftRun(db, company.companyId, [ids["sep-15"]]);
  const later = await deferrals(company, [
    { key: "sep-30", scheduledDate: "2026-09-30", amount: 50 },
    { key: "oct-31", scheduledDate: "2026-10-31", amount: 70 }
  ]);

  const result = await recalculate(company, runId);

  expect(result).toEqual({
    runId: "RR-TEST",
    lineCount: 2,
    changed: true,
    deleted: false
  });
  // Every line is stamped back onto its row (the join is on runLineId),
  // and the October row stays out of a September run.
  expect(await runLines(company, runId)).toEqual(
    [
      { scheduleId: ids["sep-15"], amount: 100 },
      { scheduleId: later["sep-30"], amount: 50 }
    ].sort((a, b) => a.scheduleId.localeCompare(b.scheduleId))
  );
});

test("recalculating takes a held row's current amount and reports an up-to-date run as unchanged", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);

  const ids = await deferrals(company, [
    { key: "sep-30", scheduledDate: "2026-09-30", amount: 100 }
  ]);
  const runId = await holdInDraftRun(db, company.companyId, [ids["sep-30"]]);

  expect((await recalculate(company, runId)).changed).toBe(false);

  await db
    .updateTable("revenueRecognitionSchedule")
    .set({ amount: 60 })
    .where("id", "=", ids["sep-30"])
    .execute();
  expect((await recalculate(company, runId)).changed).toBe(true);
  expect(await runLines(company, runId)).toEqual([
    { scheduleId: ids["sep-30"], amount: 60 }
  ]);
});

test("recalculating a Draft with nothing left due deletes it and releases its rows", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);

  const ids = await deferrals(company, [
    { key: "sep-30", scheduledDate: "2026-09-30", amount: 100 }
  ]);
  const runId = await holdInDraftRun(db, company.companyId, [ids["sep-30"]]);
  await db
    .updateTable("revenueRecognitionSchedule")
    .set({ scheduledDate: "2026-10-31" })
    .where("id", "=", ids["sep-30"])
    .execute();

  expect(await recalculate(company, runId)).toEqual({
    runId: "RR-TEST",
    lineCount: 0,
    changed: true,
    deleted: true
  });
  expect(
    await db
      .selectFrom("revenueRecognitionRun")
      .select("id")
      .where("id", "=", runId)
      .executeTakeFirst()
  ).toBeUndefined();
  const row = await db
    .selectFrom("revenueRecognitionSchedule")
    .select("runLineId")
    .where("id", "=", ids["sep-30"])
    .executeTakeFirstOrThrow();
  expect(row.runLineId).toBeNull();
});

test("recalculating refuses a posted run", async ({ db }) => {
  const company = await createInvoicedCompany(db);

  const ids = await deferrals(company, [
    { key: "sep-30", scheduledDate: "2026-09-30", amount: 100 }
  ]);
  const runId = await holdInDraftRun(db, company.companyId, [ids["sep-30"]]);
  await db
    .updateTable("revenueRecognitionRun")
    .set({ status: "Posted" })
    .where("id", "=", runId)
    .execute();

  await expect(recalculate(company, runId)).rejects.toThrow(
    "only a draft can be recalculated"
  );
});

async function propose(f: InvoicedCompany, periodEnd: string) {
  // The payment fixture seeds only the journal sequence.
  await f.db
    .insertInto("sequence")
    .values({
      table: "revenueRecognitionRun",
      name: "Test runs",
      prefix: "RR-",
      companyId: f.companyId
    })
    .onConflict((oc) => oc.doNothing())
    .execute();
  const result = await invokePosting(
    handlesOf({
      db: f.db,
      companyId: f.companyId,
      userId: "system"
    }),
    "propose-revenue-recognition-run",
    { periodEnd },
    proposeRevenueRecognitionRun
  );
  if (result.error) throw result.error;
  return result.data;
}

test("a period with a posted run takes a second run for rows that fell due after it posted", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);

  const ids = await deferrals(company, [
    { key: "sep-15", scheduledDate: "2026-09-15", amount: 100 }
  ]);
  const firstRunId = await holdInDraftRun(db, company.companyId, [
    ids["sep-15"]
  ]);
  await db
    .updateTable("revenueRecognitionRun")
    .set({ status: "Posted" })
    .where("id", "=", firstRunId)
    .execute();
  const late = await deferrals(company, [
    { key: "sep-30", scheduledDate: "2026-09-30", amount: 50 }
  ]);

  const second = await propose(company, "2026-09-30");

  expect(second?.lineCount).toBe(1);
  expect(second?.id).not.toBe(firstRunId);
  expect(await runLines(company, second!.id)).toEqual([
    { scheduleId: late["sep-30"], amount: 50 }
  ]);
});

test("a period with a Draft run is recalculated, not proposed again", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);

  const ids = await deferrals(company, [
    { key: "sep-15", scheduledDate: "2026-09-15", amount: 100 }
  ]);
  await holdInDraftRun(db, company.companyId, [ids["sep-15"]]);
  await deferrals(company, [
    { key: "sep-30", scheduledDate: "2026-09-30", amount: 50 }
  ]);

  await expect(propose(company, "2026-09-30")).rejects.toThrow(
    "RR-TEST is already a draft for this period"
  );
});

test("recalculating a Draft that held only a replaced contract month keeps the run and claims what is due", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);

  const contractId = `${company.companyId}-contract`;
  const contractLineId = `${company.companyId}-contract-line`;
  const orphanId = `${company.companyId}-orphan`;
  await db.transaction().execute(async (trx) => {
    // The contract line names an item this fixture has no reason to build;
    // only the held schedule row matters here.
    await sql`SET LOCAL session_replication_role = replica`.execute(trx);
    await trx
      .insertInto("customerContract")
      .values({
        id: contractId,
        customerContractId: "CON-TEST",
        name: "Test contract",
        status: "Active",
        customerId: company.customerId,
        closeDate: "2026-07-01",
        startDate: "2026-07-01",
        currencyCode: "USD",
        companyId: company.companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("customerContractLine")
      .values({
        id: contractLineId,
        customerContractId: contractId,
        revenueType: "Recurring",
        rateUnit: "Month",
        itemId: `${company.companyId}-item`,
        rate: 420,
        startDate: "2026-07-01",
        companyId: company.companyId,
        createdBy: "system"
      })
      .execute();
    await sql`SET LOCAL session_replication_role = origin`.execute(trx);
    // A contract row whose plan month an amendment replaced: its
    // `customerContractRevenueId` is null, so the contract synthesizer
    // drops it.
    await trx
      .insertInto("revenueRecognitionSchedule")
      .values({
        id: orphanId,
        type: "Deferral",
        status: "Planned",
        customerContractLineId: contractLineId,
        periodStart: "2026-09-01",
        periodEnd: "2026-09-30",
        scheduledDate: "2026-09-30",
        amount: 420,
        debitAccountId: company.account("control"),
        creditAccountId: company.account("sales"),
        companyId: company.companyId,
        createdBy: "system"
      })
      .execute();
  });
  const runId = await holdInDraftRun(db, company.companyId, [orphanId]);
  const later = await deferrals(company, [
    { key: "sep-30", scheduledDate: "2026-09-30", amount: 50 }
  ]);

  expect(await recalculate(company, runId)).toEqual({
    runId: "RR-TEST",
    lineCount: 1,
    changed: true,
    deleted: false
  });
  expect(await runLines(company, runId)).toEqual([
    { scheduleId: later["sep-30"], amount: 50 }
  ]);
  expect(
    await db
      .selectFrom("revenueRecognitionSchedule")
      .select("id")
      .where("id", "=", orphanId)
      .executeTakeFirst()
  ).toBeUndefined();
});

test("a proposal's periodEnd must be a real month end", () => {
  const accepts = (periodEnd: string) =>
    proposeRevenueRecognitionRunInput.safeParse({ periodEnd }).success;
  expect(accepts("2026-09-30")).toBe(true);
  expect(accepts("2028-02-29")).toBe(true);
  // Mid-month, an impossible day and an impossible month are input errors,
  // not a 500 from the database.
  expect(accepts("2026-09-15")).toBe(false);
  expect(accepts("2026-02-30")).toBe(false);
  expect(accepts("2026-13-31")).toBe(false);
});

test("recalculating a lease Draft re-claims rental rows only", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);

  const rental = `${company.companyId}-rental-line`;
  const ids = await deferrals(company, [
    {
      key: "rentA",
      scheduledDate: "2026-09-30",
      amount: 40,
      rentalAgreementLineId: rental
    },
    {
      key: "rentB",
      scheduledDate: "2026-09-30",
      amount: 15,
      rentalAgreementLineId: rental
    },
    { key: "service", scheduledDate: "2026-09-30", amount: 60 }
  ]);
  const runId = await holdInDraftRun(
    db,
    company.companyId,
    [ids.rentA],
    "2026-09-30",
    "Lease"
  );

  const result = await recalculate(company, runId);
  expect(result).toMatchObject({
    lineCount: 2,
    changed: true,
    deleted: false
  });
  expect(
    (await runLines(company, runId)).map((line) => line.scheduleId)
  ).toEqual([ids.rentA, ids.rentB].sort());
});

/** Waits until `count` connections are queued behind `blockerPid`, directly or
 *  behind another waiter. */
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

test("recalculating a Draft while the period is previewed does not deadlock", async ({
  connect,
  db
}) => {
  const company = await createInvoicedCompany(db);
  const blocker = await connect();
  const recalculating = await connect();
  const previewing = await connect();
  let release!: () => void;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  let holding: Promise<void> | undefined;
  try {
    const ids = await deferrals(company, [
      { key: "sep-15", scheduledDate: "2026-09-15", amount: 100 }
    ]);
    const runId = await holdInDraftRun(db, company.companyId, [ids["sep-15"]]);
    const blockerPid = await backendPid(blocker);

    // A proposal in flight holds the proposal lock, so the recalculation
    // and the preview both queue up before either takes the second lock.
    let held!: () => void;
    const isHeld = new Promise<void>((resolve) => {
      held = resolve;
    });
    holding = blocker.transaction().execute(async (trx) => {
      await lockRecognitionProposals(trx, company.companyId);
      held();
      await released;
    });
    await isHeld;

    const handles = (conn: Kysely<KyselyDatabase>) =>
      handlesOf({ db: conn, companyId: company.companyId, userId: "system" });
    const recalculation = invokePosting(
      handles(recalculating),
      "recalculate-revenue-recognition-run",
      { runId },
      recalculateRevenueRecognitionRun
    );
    await waitForBlockedConnections(db, blockerPid, 1);
    const preview = invokePosting(
      handles(previewing),
      "preview-revenue-recognition-run",
      { periodEnd: "2026-09-30", type: "Revenue Recognition" as const },
      previewRevenueRecognitionRun
    );
    await waitForBlockedConnections(db, blockerPid, 2);
    release();
    await holding;

    const [recalculated, previewed] = await Promise.all([
      recalculation,
      preview
    ]);
    expect([recalculated.error, previewed.error]).toEqual([null, null]);
    expect(previewed.data).toEqual({ count: 0, amount: 0 });
  } finally {
    // A failed wait must not leave the proposal lock held past the test.
    release();
    await holding?.catch(() => undefined);
  }
});

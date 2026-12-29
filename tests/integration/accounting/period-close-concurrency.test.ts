// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { periodCloseTaskDefinitions } from "@carbon/database/seed-data";
import { systemServiceOf } from "@tests/helpers/handles";
import { createInvoicedCompany } from "@tests/helpers/payment";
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
  waitUntilAnyBlockedBy,
  waitUntilBlocked
} from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { vi } from "vitest";
import { reopenBankReconciliation } from "~/modules/accounting/accounting.server";
import {
  closeAccountingPeriod,
  computePeriodReadiness,
  lockAccountingPeriod,
  reopenAccountingPeriod,
  reverseJournalEntry,
  unlockAccountingPeriod
} from "~/modules/accounting/accounting.service";

function expectBlocked(operation: Promise<unknown>, blocked: Promise<void>) {
  // An early refusal would leave the race untested.
  return Promise.race([
    blocked,
    operation.then((result) => {
      throw new Error(
        `Operation finished before the lock was released: ${JSON.stringify(result)}`
      );
    })
  ]);
}

async function prepareClose(
  f: Awaited<ReturnType<typeof createInvoicedCompany>>
) {
  const period = await f.db
    .selectFrom("accountingPeriod")
    .select("id")
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  await f.db
    .updateTable("accountingPeriod")
    .set({
      closeStatus: "Locked",
      lockedAt: "2026-10-01T00:00:00Z",
      lockedBy: "system"
    })
    .where("id", "=", period.id)
    .where("companyId", "=", f.companyId)
    .execute();
  return {
    periodId: period.id,
    companyId: f.companyId,
    companyGroupId: f.groupId,
    userId: "system"
  };
}

test("close requires each company bank's completed statement through period end and prevents concurrent reopening", async ({
  client,
  connect,
  db,
  otherCompany
}) => {
  const company = await createInvoicedCompany(db);
  const { companyId, account } = company;
  const args = await prepareClose(company);
  const definition = periodCloseTaskDefinitions.find(
    (d) => d.autoCheckKey === "bank-reconciliation-complete"
  );
  expect(definition).toMatchObject({ required: true, severity: "Blocker" });
  await db
    .insertInto("periodCloseTaskDefinition")
    .values({ ...definition!, companyId, createdBy: "system" })
    .execute();

  // The bank ID is company-scoped. A completed statement for the same ID
  // elsewhere, or for another bank here, cannot clear this bank.
  const bank = {
    id: `${companyId}-checking`,
    name: "Checking",
    companyId,
    glAccountId: account("bank"),
    currencyCode: "USD",
    createdBy: "system"
  };
  const savings = {
    ...bank,
    id: `${companyId}-savings`,
    name: "Savings",
    glAccountId: account("control")
  };
  await db
    .updateTable("account")
    .set({ accountType: "Bank" })
    .where("companyGroupId", "=", company.groupId)
    .where("id", "in", [bank.glAccountId, savings.glAccountId])
    .execute();
  await db
    .updateTable("account")
    .set({ accountType: "Bank" })
    .where("companyGroupId", "=", otherCompany.groupId)
    .where("id", "=", otherCompany.account("bank"))
    .execute();
  await db
    .insertInto("bankAccount")
    .values([
      { ...bank, openingStatementDate: "2026-08-31" },
      savings,
      {
        ...bank,
        companyId: otherCompany.companyId,
        glAccountId: otherCompany.account("bank")
      }
    ])
    .execute();
  const statement = {
    companyId,
    bankAccountId: bank.id,
    statementDate: "2026-09-30",
    reconciliationId: "BR-2",
    status: "Completed" as const,
    createdBy: "system"
  };
  await db
    .insertInto("bankReconciliation")
    .values([
      { ...statement, reconciliationId: "BR-1", statementDate: "2026-09-29" },
      { ...statement, status: "In Progress" },
      { ...statement, companyId: otherCompany.companyId },
      {
        ...statement,
        bankAccountId: savings.id,
        reconciliationId: "BR-3",
        statementDate: "2026-10-01"
      }
    ])
    .execute();

  const refused = await closeAccountingPeriod(client, db, args);
  expect(refused.error?.message).toBe(
    '"Reconcile bank accounts" has unresolved blocking issues'
  );
  const { id } = await db
    .updateTable("bankReconciliation")
    .set({ status: "Completed" })
    .where("companyId", "=", companyId)
    .where("reconciliationId", "=", statement.reconciliationId)
    .returning("id")
    .executeTakeFirstOrThrow();

  // Try to reopen after the close has read its bank check, before it commits.
  const other = await connect();
  const ctx = systemServiceOf({ ...args, db: other }, company.groupId);
  const [closer, waiter] = await Promise.all([
    backendPid(db),
    backendPid(other)
  ]);
  let reopening: ReturnType<typeof reopenBankReconciliation> | undefined;
  const closing = pausingAfterSelect(db, "bankAccount", async () => {
    reopening = reopenBankReconciliation(ctx, { id, bankAccountId: bank.id });
    await waitUntilBlocked(await connect(), closer, waiter);
  });
  expect(await closeAccountingPeriod(client, closing, args)).toEqual({
    data: { id: args.periodId },
    error: null
  });
  expect(await reopening).toBeRefused({
    category: "rule",
    message: expect.stringContaining("closed accounting period")
  });
  expect(
    await db
      .selectFrom("bankReconciliation")
      .select("status")
      .where("companyId", "=", companyId)
      .where("id", "=", id)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Completed" });
});

test("bank readiness counts only required active banks after their opening statement and skips external posting sync", async ({
  client,
  db,
  company
}) => {
  const { companyId, account } = company;
  const check = async () => {
    const empty = { count: 0, amount: 0, error: null };
    const { checks } = await computePeriodReadiness(
      client,
      db,
      companyId,
      "2026-09-01",
      "2026-09-30",
      { revenue: empty, lease: empty, depreciation: empty }
    );
    return checks.find(
      (c) => c.autoCheckKey === "bank-reconciliation-complete"
    );
  };
  const passed = { failing: false, count: 0 };
  expect(await check()).toMatchObject(passed);
  const bank = { companyId, currencyCode: "USD", createdBy: "system" };
  await db
    .updateTable("account")
    .set({ accountType: "Bank" })
    .where("companyGroupId", "=", company.groupId)
    .where("id", "in", [account("bank"), account("receivables")])
    .execute();
  await db
    .insertInto("bankAccount")
    .values([
      {
        ...bank,
        name: "Closed",
        glAccountId: account("filler"),
        active: false
      },
      {
        ...bank,
        name: "Petty cash",
        glAccountId: account("receivables"),
        reconciliationRequired: false
      },
      {
        ...bank,
        name: "New",
        glAccountId: account("bank"),
        openingStatementDate: "2026-09-30"
      }
    ])
    .execute();
  expect(await check()).toMatchObject(passed);

  await db
    .updateTable("bankAccount")
    .set({ openingStatementDate: "2026-09-29" })
    .where("companyId", "=", companyId)
    .where("glAccountId", "=", account("bank"))
    .execute();
  await db
    .insertInto("companyIntegration")
    .values({
      id: "xero",
      companyId,
      active: true,
      metadata: { settings: { syncEnabled: false } },
      updatedBy: "system"
    })
    .execute();
  expect(await check()).toMatchObject({
    failing: true,
    count: 1,
    severity: "Blocker"
  });
  await db
    .updateTable("companyIntegration")
    .set({ metadata: { settings: { syncEnabled: true } } })
    .where("companyId", "=", companyId)
    .where("id", "=", "xero")
    .execute();
  expect(await check()).toMatchObject(passed);
});

test("close waits for an in-flight period writer and evaluates its committed checklist blockers", async ({
  client,
  connect,
  db
}) => {
  const company = await createInvoicedCompany(db);
  const writer = await connect();
  const monitor = await connect();
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let writing: Promise<void> | undefined;
  let closing: ReturnType<typeof closeAccountingPeriod> | undefined;
  try {
    const args = await prepareClose(company);
    await db
      .insertInto("periodCloseTaskDefinition")
      .values({
        companyId: company.companyId,
        name: "Post draft journals",
        taskType: "Auto",
        autoCheckKey: "draft-journals",
        required: true,
        severity: "Blocker",
        createdBy: "system"
      })
      .execute();
    const [writerPid, closePid] = await Promise.all([
      backendPid(writer),
      backendPid(db)
    ]);
    writing = writer.transaction().execute(async (trx) => {
      await trx
        .selectFrom("accountingPeriod")
        .select("id")
        .where("id", "=", args.periodId)
        .where("companyId", "=", company.companyId)
        .forShare()
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("journal")
        .values({
          companyId: company.companyId,
          accountingPeriodId: args.periodId,
          journalEntryId: "CLOSE-CONCURRENT-DRAFT",
          sourceType: "Manual",
          status: "Draft",
          postingDate: "2026-09-15",
          createdBy: "system"
        })
        .execute();
      held.resolve();
      await release.promise;
    });
    await Promise.race([held.promise, writing]);
    closing = closeAccountingPeriod(client, db, args);
    await waitUntilBlocked(monitor, writerPid, closePid);
    release.resolve();
    await writing;
    const result = await closing;
    expect(result).toEqual({
      data: null,
      error: expect.objectContaining({
        message: '"Post draft journals" has unresolved blocking issues'
      })
    });
    expect(
      await db
        .selectFrom("accountingPeriod")
        .select("closeStatus")
        .where("companyId", "=", company.companyId)
        .where("id", "=", args.periodId)
        .executeTakeFirstOrThrow()
    ).toEqual({ closeStatus: "Locked" });
    expect(
      await db
        .selectFrom("accountingPeriodBalance")
        .select("id")
        .where("companyId", "=", company.companyId)
        .execute()
    ).toEqual([]);
  } finally {
    release.resolve();
    await Promise.allSettled([writing, closing]);
  }
});

test("close can instantiate checklist tasks while holding its period lock and rejects later accounting adjustments", async ({
  client,
  connect,
  db
}) => {
  const company = await createInvoicedCompany(db);
  const instantiator = await connect();
  const adjuster = await connect();
  const monitor = await connect();
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let instantiating: Promise<void> | undefined;
  let closing: ReturnType<typeof closeAccountingPeriod> | undefined;
  let reversalResult: ReturnType<typeof reverseJournalEntry> | undefined;
  try {
    const args = await prepareClose(company);
    const original = await db
      .selectFrom("journal")
      .select("id")
      .where("companyId", "=", company.companyId)
      .where("status", "=", "Posted")
      .executeTakeFirstOrThrow();
    const definition = await db
      .insertInto("periodCloseTaskDefinition")
      .values({
        companyId: company.companyId,
        name: "Invoice shipped sales orders",
        taskType: "Auto",
        autoCheckKey: "shipped-not-invoiced",
        required: true,
        severity: "Warning",
        createdBy: "system"
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const [instantiatorPid, closePid, adjusterPid] = await Promise.all([
      backendPid(instantiator),
      backendPid(db),
      backendPid(adjuster)
    ]);
    instantiating = instantiator.transaction().execute(async (trx) => {
      // A competing checklist insertion pauses the close at its FK-compatible upsert.
      await trx
        .insertInto("periodCloseTask")
        .values({
          companyId: company.companyId,
          accountingPeriodId: args.periodId,
          definitionId: definition.id,
          sortOrder: 1,
          name: "Invoice shipped sales orders",
          taskType: "Auto",
          autoCheckKey: "shipped-not-invoiced",
          required: true,
          severity: "Warning",
          createdBy: "system"
        })
        .execute();
      held.resolve();
      await release.promise;
    });
    await Promise.race([held.promise, instantiating]);
    closing = closeAccountingPeriod(client, db, args);
    await expectBlocked(
      closing,
      waitUntilAnyBlockedBy(monitor, instantiatorPid, () => false)
    );
    // An accounting adjustment (reversal) dated in the Locked period resolves
    // September, then blocks behind the close's FOR NO KEY UPDATE lock.
    reversalResult = reverseJournalEntry(client, adjuster, original.id, {
      companyId: company.companyId,
      userId: "system",
      postingDate: "2026-09-15"
    });
    await expectBlocked(
      reversalResult,
      waitUntilBlocked(monitor, closePid, adjusterPid)
    );
    release.resolve();
    await instantiating;
    expect(await closing).toEqual({
      data: { id: args.periodId },
      error: null
    });
    const rejectedReversal = await reversalResult;
    expect(rejectedReversal).toMatchObject({
      data: null,
      error: {
        message: "Accounting period is closed. Reopen it before posting."
      }
    });
    expect(
      await db
        .selectFrom("journal")
        .select(["status", "reversedById"])
        .where("companyId", "=", company.companyId)
        .where("id", "=", original.id)
        .executeTakeFirstOrThrow()
    ).toEqual({ status: "Posted", reversedById: null });
    expect(
      await db
        .selectFrom("periodCloseTask")
        .select("status")
        .where("companyId", "=", company.companyId)
        .where("definitionId", "=", definition.id)
        .executeTakeFirstOrThrow()
    ).toEqual({ status: "Done" });
    expect(
      await db
        .selectFrom("accountingPeriodBalance")
        .select("endingBalance")
        .where("companyId", "=", company.companyId)
        .where("accountId", "=", company.account("bank"))
        .where("accountingPeriodId", "=", args.periodId)
        .executeTakeFirstOrThrow()
    ).toEqual({ endingBalance: 0 });
  } finally {
    release.resolve();
    await Promise.allSettled([instantiating, closing, reversalResult]);
  }
});

test("close waits for an in-flight posting that commits an unbalanced journal and refuses without snapshots", async ({
  client,
  connect,
  db
}) => {
  const company = await createInvoicedCompany(db);
  const writer = await connect();
  const monitor = await connect();
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let writing: Promise<void> | undefined;
  let closing: ReturnType<typeof closeAccountingPeriod> | undefined;
  try {
    const args = await prepareClose(company);
    await db
      .insertInto("periodCloseTaskDefinition")
      .values({
        companyId: company.companyId,
        name: "Trial balance in balance for the period",
        taskType: "Auto",
        autoCheckKey: "tb-balanced",
        required: true,
        severity: "Blocker",
        createdBy: "system"
      })
      .execute();
    const [writerPid, closePid] = await Promise.all([
      backendPid(writer),
      backendPid(db)
    ]);
    writing = writer.transaction().execute(async (trx) => {
      await trx
        .selectFrom("accountingPeriod")
        .select("id")
        .where("id", "=", args.periodId)
        .where("companyId", "=", company.companyId)
        .forShare()
        .executeTakeFirstOrThrow();
      const inserted = await trx
        .insertInto("journal")
        .values({
          companyId: company.companyId,
          accountingPeriodId: args.periodId,
          journalEntryId: "CLOSE-CONCURRENT-UNBALANCED",
          sourceType: "Manual",
          status: "Posted",
          postingDate: "2026-09-15",
          createdBy: "system"
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .insertInto("journalLine")
        .values({
          companyId: company.companyId,
          journalId: inserted.id,
          journalLineReference: inserted.id,
          quantity: 1,
          amount: 1,
          accountId: company.account("bank")
        })
        .execute();
      held.resolve();
      await release.promise;
    });
    await Promise.race([held.promise, writing]);
    closing = closeAccountingPeriod(client, db, args);
    await waitUntilBlocked(monitor, writerPid, closePid);
    release.resolve();
    await writing;
    expect(await closing).toEqual({
      data: null,
      error: expect.objectContaining({
        message:
          '"Trial balance in balance for the period" has unresolved blocking issues'
      })
    });
    expect(
      await db
        .selectFrom("accountingPeriod")
        .select(["closeStatus", "closedAt", "closedBy"])
        .where("companyId", "=", company.companyId)
        .where("id", "=", args.periodId)
        .executeTakeFirstOrThrow()
    ).toEqual({ closeStatus: "Locked", closedAt: null, closedBy: null });
    expect(
      await db
        .selectFrom("accountingPeriodBalance")
        .select("id")
        .where("companyId", "=", company.companyId)
        .execute()
    ).toEqual([]);
    expect(
      await db
        .selectFrom("periodCloseTask")
        .select("id")
        .where("companyId", "=", company.companyId)
        .where("accountingPeriodId", "=", args.periodId)
        .where("status", "=", "Done")
        .execute()
    ).toEqual([]);
  } finally {
    release.resolve();
    await Promise.allSettled([writing, closing]);
  }
});

test("a manual journal inserted into the period while close holds its lock is rejected by the DB close trigger", async ({
  client,
  connect,
  db
}) => {
  const company = await createInvoicedCompany(db);
  const args = await prepareClose(company);
  const other = await connect();
  const monitor = await connect();
  const [closePid, otherPid] = await Promise.all([
    backendPid(db),
    backendPid(other)
  ]);
  let lateInsert: Promise<unknown> | undefined;

  const closing = pausingAfterSelect(db, "bankAccount", async () => {
    // check_accounting_period_open takes FOR SHARE on accountingPeriod, so an
    // insert dated in the closing period blocks behind closePid until commit.
    lateInsert = other
      .insertInto("journal")
      .values({
        companyId: company.companyId,
        journalEntryId: "CLOSE-LATE-ADJUSTMENT",
        sourceType: "Manual",
        status: "Draft",
        postingDate: "2026-09-15",
        createdBy: "system"
      })
      .execute();
    await expectBlocked(
      lateInsert,
      waitUntilBlocked(monitor, closePid, otherPid)
    );
  });

  expect(await closeAccountingPeriod(client, closing, args)).toEqual({
    data: { id: args.periodId },
    error: null
  });
  await expect(lateInsert).rejects.toMatchObject({
    code: "P0001",
    message: "Accounting period is closed for posting date 2026-09-15"
  });
  expect(
    await db
      .selectFrom("journal")
      .select("id")
      .where("companyId", "=", company.companyId)
      .where("journalEntryId", "=", "CLOSE-LATE-ADJUSTMENT")
      .execute()
  ).toEqual([]);
});

test("a reopen of the period before a close in flight waits for the close, then refuses", async ({
  client,
  connect,
  db
}) => {
  const company = await createInvoicedCompany(db);
  const writer = await connect();
  const reopener = await connect();
  const monitor = await connect();
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let writing: Promise<void> | undefined;
  let closing: ReturnType<typeof closeAccountingPeriod> | undefined;
  let reopening: ReturnType<typeof reopenAccountingPeriod> | undefined;
  try {
    // September is Locked and about to close; August, before it, is Closed.
    const args = await prepareClose(company);
    const august = await company.db
      .insertInto("accountingPeriod")
      .values({
        startDate: "2026-08-01",
        endDate: "2026-08-31",
        status: "Inactive",
        closeStatus: "Closed",
        closedAt: "2026-09-05T00:00:00Z",
        closedBy: "system",
        companyId: company.companyId,
        createdBy: "system"
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    const [writerPid, closePid, reopenPid] = await Promise.all([
      backendPid(writer),
      backendPid(company.db),
      backendPid(reopener)
    ]);

    // A posting's share lock on September holds the close inside its
    // transaction.
    writing = writer.transaction().execute(async (trx) => {
      await trx
        .selectFrom("accountingPeriod")
        .select("id")
        .where("id", "=", args.periodId)
        .where("companyId", "=", company.companyId)
        .forShare()
        .executeTakeFirstOrThrow();
      held.resolve();
      await release.promise;
    });
    await Promise.race([held.promise, writing]);
    closing = closeAccountingPeriod(client, company.db, args);
    await waitUntilBlocked(monitor, writerPid, closePid);

    reopening = reopenAccountingPeriod(reopener, {
      periodId: august.id,
      companyId: company.companyId,
      userId: "system"
    });
    await expectBlocked(
      reopening,
      waitUntilBlocked(monitor, closePid, reopenPid)
    );

    release.resolve();
    await writing;
    expect(await closing).toEqual({
      data: { id: args.periodId },
      error: null
    });
    expect(await reopening).toEqual({
      data: null,
      error: {
        message:
          "Later periods must be reopened first (reopen from the most recent close backwards)"
      }
    });
    expect(
      await company.db
        .selectFrom("accountingPeriod")
        .select(["id", "closeStatus"])
        .where("companyId", "=", company.companyId)
        .orderBy("startDate")
        .execute()
    ).toEqual([
      { id: august.id, closeStatus: "Closed" },
      { id: args.periodId, closeStatus: "Closed" }
    ]);
  } finally {
    release.resolve();
    await Promise.allSettled([writing, closing, reopening]);
  }
});

test("an unlock that read the period Locked refuses when a close commits before its update", async ({
  client,
  connect,
  db
}) => {
  const company = await createInvoicedCompany(db);
  const writer = await connect();
  const monitor = await connect();
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let writing: Promise<void> | undefined;
  let closing: ReturnType<typeof closeAccountingPeriod> | undefined;
  let unlocking: ReturnType<typeof unlockAccountingPeriod> | undefined;
  try {
    const args = await prepareClose(company);
    const [writerPid, closePid] = await Promise.all([
      backendPid(writer),
      backendPid(company.db)
    ]);

    writing = writer.transaction().execute(async (trx) => {
      await trx
        .selectFrom("accountingPeriod")
        .select("id")
        .where("id", "=", args.periodId)
        .where("companyId", "=", company.companyId)
        .forShare()
        .executeTakeFirstOrThrow();
      held.resolve();
      await release.promise;
    });
    await Promise.race([held.promise, writing]);
    closing = closeAccountingPeriod(client, company.db, args);
    await waitUntilBlocked(monitor, writerPid, closePid);

    unlocking = unlockAccountingPeriod(client, args);
    await expectBlocked(unlocking, waitForUnlockQueued(monitor, closePid));

    release.resolve();
    await writing;
    expect(await closing).toEqual({
      data: { id: args.periodId },
      error: null
    });
    // A refusal carries only a message; a database error would also carry its code.
    expect(await unlocking).toEqual({
      data: null,
      error: { message: expect.any(String) }
    });
    expect(
      await company.db
        .selectFrom("accountingPeriod")
        .select(["closeStatus", "lockedBy"])
        .where("id", "=", args.periodId)
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow()
    ).toEqual({ closeStatus: "Closed", lockedBy: "system" });
  } finally {
    release.resolve();
    await Promise.allSettled([writing, closing, unlocking]);
  }
});

/** The unlock's update runs on a PostgREST backend: wait until one is queued on the period row behind the close. */
async function waitForUnlockQueued(
  db: Kysely<KyselyDatabase>,
  closePid: number
) {
  await vi.waitUntil(
    async () => {
      const { rows } = await sql<{ queued: boolean }>`
      SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity
        WHERE pid <> ${closePid}
          AND cardinality(pg_blocking_pids(pid)) > 0
          AND query ILIKE '%UPDATE "public"."accountingPeriod"%'
      ) AS queued
    `.execute(db);
      return rows[0]?.queued;
    },
    { timeout: 15_000, interval: 20 }
  );
}

for (const failedCheck of [
  { table: "shipmentFixedAssetLine", key: "shipped-not-invoiced" },
  { table: "indirectPool", key: "burden-computed" }
]) {
  test(`an optional ${failedCheck.key} query failure remains a warning and does not abort closing`, async ({
    client,
    db
  }) => {
    const company = await createInvoicedCompany(db);
    try {
      const args = await prepareClose(company);
      const definition = await db
        .insertInto("periodCloseTaskDefinition")
        .values({
          companyId: company.companyId,
          name: "Invoice shipped sales orders",
          taskType: "Auto",
          autoCheckKey: failedCheck.key,
          required: false,
          severity: "Warning",
          createdBy: "system"
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await db
        .insertInto("periodCloseTaskDefinition")
        .values({
          companyId: company.companyId,
          name: "Close earned value",
          taskType: "Auto",
          autoCheckKey: "earned-value-closed",
          required: true,
          severity: "Warning",
          createdBy: "system"
        })
        .execute();
      // Only this connection sees the failing view; company data stays untouched.
      await sql`CREATE TEMP VIEW ${sql.id(failedCheck.table)} AS
        SELECT * FROM ${sql.id("public", failedCheck.table)} WHERE 1 / 0 = 0`.execute(
        db
      );
      const emptyPreview = { count: 0, amount: 0, error: null };
      const result = await closeAccountingPeriod(
        client,
        db,
        args,
        async () => ({
          revenue: emptyPreview,
          lease: emptyPreview,
          depreciation: emptyPreview
        }),
        { governmentContracting: true }
      );
      expect(result).toEqual({ data: { id: args.periodId }, error: null });
      expect(
        await db
          .selectFrom("accountingPeriod")
          .select("closeStatus")
          .where("id", "=", args.periodId)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow()
      ).toEqual({ closeStatus: "Closed" });
      expect(
        await db
          .selectFrom("periodCloseTask")
          .select("status")
          .where("definitionId", "=", definition.id)
          .where("companyId", "=", company.companyId)
          .executeTakeFirstOrThrow()
      ).toEqual({ status: "Open" });
      expect(
        await db
          .selectFrom("accountingPeriodBalance")
          .select("endingBalance")
          .where("accountingPeriodId", "=", args.periodId)
          .where("companyId", "=", company.companyId)
          .where("accountId", "=", company.account("bank"))
          .executeTakeFirstOrThrow()
      ).toEqual({ endingBalance: 0 });
    } finally {
      await sql`DROP VIEW IF EXISTS ${sql.id("pg_temp", failedCheck.table)}`.execute(
        db
      );
    }
  });
}

// The rounds start from each lifecycle state the two periods can race from.
const PERIOD_STARTS = [
  { august: "Closed", september: "Locked" },
  { august: "Locked", september: "Locked" },
  { august: "Closed", september: "Closed" }
] as const;
const PERIOD_ROUNDS = raceRounds(12);
/** Refusals of a lock, unlock, close or reopen called on a period in the wrong state. */
const PERIOD_LIFECYCLE_REFUSALS =
  /only open periods can be locked|only locked periods can be unlocked|already closed|must be locked before closing|earlier periods must be closed first|later periods must be reopened first|is not closed/i;

test(
  "locks, unlocks, closes and reopens of two periods at once never leave a Closed period after an open one",
  { timeout: raceTimeout(PERIOD_ROUNDS, 3_000) },
  async ({ client, db }) => {
    const company = await createInvoicedCompany(db);
    const september = (await prepareClose(company)).periodId;
    const august = (
      await company.db
        .insertInto("accountingPeriod")
        .values({
          startDate: "2026-08-01",
          endDate: "2026-08-31",
          status: "Inactive",
          closeStatus: "Closed",
          companyId: company.companyId,
          createdBy: "system"
        })
        .returning("id")
        .executeTakeFirstOrThrow()
    ).id;
    const args = (periodId: string) => ({
      periodId,
      companyId: company.companyId,
      companyGroupId: company.groupId,
      userId: "system"
    });

    await race({
      rounds: PERIOD_ROUNDS,
      // A close reads for tens of milliseconds before it locks: a wider
      // spread lets it run ahead of a reopen or an unlock in some rounds.
      maxDelayMs: 150,
      setup: async (round) => {
        const start = PERIOD_STARTS[(round - 1) % PERIOD_STARTS.length]!;
        await company.db
          .deleteFrom("accountingPeriodBalance")
          .where("companyId", "=", company.companyId)
          .execute();
        for (const [periodId, closeStatus] of [
          [august, start.august],
          [september, start.september]
        ] as const) {
          await company.db
            .updateTable("accountingPeriod")
            .set({
              closeStatus,
              lockedAt: "2026-10-01T00:00:00Z",
              lockedBy: "system",
              closedAt:
                closeStatus === "Closed" ? "2026-10-02T00:00:00Z" : null,
              closedBy: closeStatus === "Closed" ? "system" : null
            })
            .where("id", "=", periodId)
            .where("companyId", "=", company.companyId)
            .execute();
        }
      },
      operations: {
        lockAugust: () => lockAccountingPeriod(client, args(august)),
        unlockAugust: () => unlockAccountingPeriod(client, args(august)),
        closeAugust: (db) => closeAccountingPeriod(client, db, args(august)),
        closeSeptember: (db) =>
          closeAccountingPeriod(client, db, args(september)),
        reopenAugust: (db) => reopenAccountingPeriod(db, args(august)),
        reopenSeptember: (db) => reopenAccountingPeriod(db, args(september))
      },
      invariant: async (_, outcomes) => {
        // Each operation may find the period in a state it does not apply
        // to; any other refusal is a broken lifecycle call.
        expect({
          deadlocked: deadlocked(outcomes),
          unexpected: unexpectedRefusals(outcomes, PERIOD_LIFECYCLE_REFUSALS),
          somethingApplied: succeeded(outcomes).length > 0
        }).toEqual({ deadlocked: [], unexpected: [], somethingApplied: true });
        const periods = await company.db
          .selectFrom("accountingPeriod")
          .select(["id", "closeStatus"])
          .where("companyId", "=", company.companyId)
          .orderBy("startDate")
          .execute();
        const firstOpen = periods.findIndex(
          (period) => period.closeStatus !== "Closed"
        );
        const closedAfterOpen =
          firstOpen < 0
            ? []
            : periods
                .slice(firstOpen + 1)
                .filter((period) => period.closeStatus === "Closed");
        expect({ periods, closedAfterOpen }).toMatchObject({
          closedAfterOpen: []
        });
        const snapshots = await company.db
          .selectFrom("accountingPeriodBalance")
          .select("accountingPeriodId")
          .distinct()
          .where("companyId", "=", company.companyId)
          .execute();
        const closed = new Set(
          periods
            .filter((period) => period.closeStatus === "Closed")
            .map((period) => period.id)
        );
        expect(
          snapshots
            .map((row) => row.accountingPeriodId)
            .filter((periodId) => !closed.has(periodId))
        ).toEqual([]);
      }
    });
  }
);

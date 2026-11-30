// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Kysely, KyselyDatabase } from "@carbon/database/client";
import { sql } from "kysely";
import {
  closeAccountingPeriod,
  lockAccountingPeriod,
  postJournalEntry,
  reopenAccountingPeriod,
  unlockAccountingPeriod
} from "~/modules/accounting/accounting.service";
import { createInvoicedCompany } from "../../helpers/payment";
import {
  deadlocked,
  race,
  raceRounds,
  raceTimeout,
  succeeded,
  unexpectedRefusals
} from "../../helpers/race";
import { expect, test } from "../../helpers/test";

function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function waitForBlockedConnection(
  db: Kysely<KyselyDatabase>,
  blockerPid: number,
  waitingPid?: number
) {
  const deadline = performance.now() + 15_000;
  while (performance.now() < deadline) {
    const { rows } = await sql<{ blocked: boolean }>`
      SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity
        WHERE ${blockerPid} = ANY(pg_blocking_pids(pid))
          AND (${waitingPid ?? null}::int IS NULL OR pid = ${waitingPid ?? null}::int)
      ) AS blocked
    `.execute(db);
    if (rows[0]?.blocked) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("Expected database connection to wait for the held lock");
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

test("close waits for an in-flight period writer and evaluates its committed checklist blockers", async ({
  client,
  connect,
  db
}) => {
  const company = await createInvoicedCompany(db);
  const writer = await connect();
  const monitor = await connect();
  const held = signal();
  const release = signal();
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
    const {
      rows: [writerPid]
    } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(
      writer
    );
    const {
      rows: [closePid]
    } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(db);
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
    void writing.catch(() => {});
    await Promise.race([held.promise, writing]);
    closing = closeAccountingPeriod(client, db, args);
    await waitForBlockedConnection(monitor, writerPid!.pid, closePid!.pid);
    release.resolve();
    await writing;
    const result = await closing;
    expect(result.data).toBeNull();
    expect(result.error).not.toBeNull();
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
    await writing?.catch(() => {});
    await closing?.catch(() => {});
  }
});

test("close can instantiate checklist tasks while holding its period lock and rejects later accounting adjustments", async ({
  client,
  connect,
  db
}) => {
  const company = await createInvoicedCompany(db);
  const instantiator = await connect();
  const monitor = await connect();
  const held = signal();
  const release = signal();
  let instantiating: Promise<void> | undefined;
  let closing: ReturnType<typeof closeAccountingPeriod> | undefined;
  let postingResult: ReturnType<typeof postJournalEntry> | undefined;
  try {
    const args = await prepareClose(company);
    const journal = await db
      .insertInto("journal")
      .values({
        companyId: company.companyId,
        journalEntryId: "CLOSE-LATE-ADJUSTMENT",
        sourceType: "Manual",
        status: "Draft",
        postingDate: "2026-09-15",
        createdBy: "system"
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db
      .insertInto("journalLine")
      .values(
        [
          { accountId: company.account("bank"), amount: 10 },
          { accountId: company.account("sales"), amount: 10 }
        ].map((line) => ({
          ...line,
          companyId: company.companyId,
          journalId: journal.id,
          quantity: 1,
          journalLineReference: journal.id
        }))
      )
      .execute();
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
    const {
      rows: [instantiatorPid]
    } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(
      instantiator
    );
    const {
      rows: [closePid]
    } = await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(db);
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
    void instantiating.catch(() => {});
    await Promise.race([held.promise, instantiating]);
    closing = closeAccountingPeriod(client, db, args);
    await waitForBlockedConnection(monitor, instantiatorPid!.pid);
    postingResult = postJournalEntry(client, journal.id, "system");
    void postingResult.catch(() => {});
    await Promise.race([
      waitForBlockedConnection(monitor, closePid!.pid),
      postingResult.then((result) => {
        throw new Error(
          `Posting completed before the close released its lock: ${JSON.stringify(result)}`
        );
      })
    ]);
    release.resolve();
    await instantiating;
    expect(await closing).toEqual({
      data: { id: args.periodId },
      error: null
    });
    const rejectedPosting = await postingResult;
    expect(rejectedPosting.data).toBeNull();
    expect(rejectedPosting.error).not.toBeNull();
    expect(
      await db
        .selectFrom("journal")
        .select("status")
        .where("companyId", "=", company.companyId)
        .where("id", "=", journal.id)
        .executeTakeFirstOrThrow()
    ).toEqual({ status: "Draft" });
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
    await instantiating?.catch(() => {});
    await closing?.catch(() => {});
    await postingResult?.catch(() => {});
  }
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
  const held = signal();
  const release = signal();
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
    const pid = async (db: Kysely<KyselyDatabase>) =>
      (await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(db))
        .rows[0]!.pid;
    const writerPid = await pid(writer);
    const closePid = await pid(company.db);
    const reopenPid = await pid(reopener);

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
    void writing.catch(() => {});
    await Promise.race([held.promise, writing]);
    closing = closeAccountingPeriod(client, company.db, args);
    await waitForBlockedConnection(monitor, writerPid, closePid);

    reopening = reopenAccountingPeriod(reopener, {
      periodId: august.id,
      companyId: company.companyId,
      userId: "system"
    });
    void reopening.catch(() => {});
    await waitForBlockedConnection(monitor, closePid, reopenPid);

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
    await writing?.catch(() => {});
    await closing?.catch(() => {});
    await reopening?.catch(() => {});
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
  const held = signal();
  const release = signal();
  let writing: Promise<void> | undefined;
  let closing: ReturnType<typeof closeAccountingPeriod> | undefined;
  let unlocking: ReturnType<typeof unlockAccountingPeriod> | undefined;
  try {
    const args = await prepareClose(company);
    const pid = async (db: Kysely<KyselyDatabase>) =>
      (await sql<{ pid: number }>`SELECT pg_backend_pid() AS pid`.execute(db))
        .rows[0]!.pid;
    const writerPid = await pid(writer);
    const closePid = await pid(company.db);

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
    void writing.catch(() => {});
    await Promise.race([held.promise, writing]);
    closing = closeAccountingPeriod(client, company.db, args);
    await waitForBlockedConnection(monitor, writerPid, closePid);

    unlocking = unlockAccountingPeriod(client, args);
    void unlocking.catch(() => {});
    await waitForUnlockQueued(monitor, args.periodId, closePid);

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
    await writing?.catch(() => {});
    await closing?.catch(() => {});
    await unlocking?.catch(() => {});
  }
});

/** The unlock's update runs on a PostgREST backend: wait until one is queued on the period row behind the close. */
async function waitForUnlockQueued(
  db: Kysely<KyselyDatabase>,
  periodId: string,
  closePid: number
) {
  const deadline = performance.now() + 15_000;
  while (performance.now() < deadline) {
    const { rows } = await sql<{ queued: boolean }>`
      SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity
        WHERE pid <> ${closePid}
          AND cardinality(pg_blocking_pids(pid)) > 0
          AND query ILIKE '%UPDATE "public"."accountingPeriod"%'
      ) AS queued
    `.execute(db);
    if (rows[0]?.queued) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(
    `Expected the unlock of ${periodId} to wait for the period row`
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

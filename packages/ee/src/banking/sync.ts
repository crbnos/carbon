// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { postingOrThrow } from "@carbon/api/postings.server";
import {
  bankOpeningError,
  lockBankCutover
} from "@carbon/database/accounting-cutover-reads";
import {
  type Kysely,
  type KyselyDatabase,
  type KyselyTx,
  withTransaction
} from "@carbon/database/client";
import { toInstant } from "@carbon/database/production-record";
import { RuleError, ValidationError } from "@carbon/errors";
import { chunkArray } from "@carbon/utils/arrays";
import { sql } from "kysely";
import { withTriggersDisabled } from "../accounting/core/utils";
import { requireEntitlement } from "../entitlements.server";
import { companyHasFeature } from "../plan.server";
import { bankFeedProvider, loadBankFeed } from "./connection";
import { collectBankChanges, planBankFeed } from "./plan";
import {
  type BankFeedChanges,
  type BankFeedLine,
  BankFeedLoginRequired,
  type BankFeedProvider,
  BankFeedUnavailable
} from "./types";

type Db = Kysely<KyselyDatabase>;
type Binding = Awaited<ReturnType<typeof loadBankFeed>>;

const BATCH_SIZE = 500;
const SYNC_ERROR = "The bank feed could not sync.";

async function importChanges(
  db: KyselyTx,
  companyId: string,
  userId: string,
  bankAccountId: string,
  changes: Pick<BankFeedChanges, "posted" | "removed">,
  feed?: Binding["feed"]
) {
  const observations = collectBankChanges(changes);
  const hashes = [...observations.keys()];
  // Use the writer's lock order. Reopening, file undo and another import
  // cannot change what the planner sees while it classifies the whole pull.
  const settings = await lockBankCutover(db, companyId);
  const register = await db
    .selectFrom("bankAccount")
    .select("openingStatementDate")
    .where("companyId", "=", companyId)
    .where("id", "=", bankAccountId)
    .where("active", "=", true)
    .forUpdate()
    .executeTakeFirst();
  if (!register)
    throw new RuleError({ message: "Select an active bank account." });
  const [stored, latest] = await Promise.all([
    db
      .selectFrom("bankStatementLine")
      .select([
        "id",
        sql<boolean>`"matchStatus" = 'Excluded'`.as("excluded"),
        sql<boolean>`"openingCoverage" IS NOT NULL`.as("covered"),
        "externalLineHash",
        "transactionDate",
        "valueDate",
        "amount",
        "currencyCode",
        "memo",
        "reference",
        "checkNumber",
        "counterpartyName"
      ])
      .where("companyId", "=", companyId)
      .where("bankAccountId", "=", bankAccountId)
      .where("externalLineHash", "=", sql<string>`ANY(${hashes}::text[])`)
      .execute(),
    db
      .selectFrom("bankReconciliation")
      .select("statementDate")
      .where("companyId", "=", companyId)
      .where("bankAccountId", "=", bankAccountId)
      .where("status", "=", "Completed")
      .orderBy("statementDate", "desc")
      .limit(1)
      .executeTakeFirst()
  ]);
  const { lines, reviews } = planBankFeed(
    observations,
    stored,
    feed?.startDate ?? null,
    latest?.statementDate ?? register.openingStatementDate
  );
  // With no importable rows the writer never runs its opening check.
  if (!lines.length && !settings.accountingCutoverDate) {
    const message = await bankOpeningError(
      db,
      companyId,
      register.openingStatementDate
    );
    if (message) throw new ValidationError({ message });
  }
  let imported = 0;
  let skipped = 0;
  for (const batch of chunkArray(lines, BATCH_SIZE)) {
    const result = await postingOrThrow(
      "import-bank-statement-lines",
      { db, companyId, userId },
      { bankAccountId, dryRun: !feed, lines: batch }
    );
    imported += result.imported;
    skipped += result.skipped;
  }
  if (!feed) return { imported, skipped, review: reviews.length };

  let review = 0;
  for (const batch of chunkArray(reviews, BATCH_SIZE)) {
    const recorded = await db
      .insertInto("bankFeedReview")
      .values(
        batch.map((row) => ({
          ...row,
          companyId,
          feedId: feed.id,
          createdBy: userId
        }))
      )
      .onConflict((oc) =>
        oc.columns(["companyId", "feedId", "fingerprint"]).doNothing()
      )
      .returning("id")
      .execute();
    review += recorded.length;
  }
  return { imported, skipped, review };
}

/**
 * Preview the proposed start date's posted lines through the real importer.
 * @throws If a register or transaction fails the import checks.
 */
export async function previewBankFeed(
  db: Db,
  companyId: string,
  userId: string,
  bankAccountId: string,
  lines: BankFeedLine[]
) {
  await requireEntitlement(companyId, "INTEGRATIONS");
  return withTransaction(db, (tx) =>
    importChanges(tx, companyId, userId, bankAccountId, {
      posted: lines,
      removed: []
    })
  );
}

async function checkBinding(tx: KyselyTx, before: Binding) {
  const { connection, feed } = before;
  const current = await loadBankFeed(tx, feed.companyId, feed.id, true);
  if (
    current.feed.checkpoint !== feed.checkpoint ||
    current.feed.bankAccountId !== feed.bankAccountId ||
    current.feed.startDate !== feed.startDate ||
    current.accountRef !== before.accountRef ||
    current.connection.id !== connection.id ||
    current.connection.integration !== connection.integration ||
    current.connection.secretRef !== connection.secretRef ||
    toInstant(current.feed.updatedAt ?? current.feed.createdAt) !==
      toInstant(feed.updatedAt ?? feed.createdAt) ||
    toInstant(current.connection.updatedAt ?? current.connection.createdAt) !==
      toInstant(connection.updatedAt ?? connection.createdAt)
  )
    throw new BankFeedUnavailable();
}

function updateFeed(tx: KyselyTx, { feed }: Binding) {
  return tx
    .updateTable("bankFeed")
    .set({ updatedBy: feed.createdBy, updatedAt: sql`now()` })
    .where("companyId", "=", feed.companyId)
    .where("id", "=", feed.id)
    .where("connectionId", "=", feed.connectionId)
    .where("bankAccountId", "=", feed.bankAccountId)
    .where("active", "=", true)
    .where(sql<boolean>`"checkpoint" IS NOT DISTINCT FROM ${feed.checkpoint}`)
    .returning("id");
}

async function pullAndCommit(
  db: Db,
  binding: Binding,
  override?: BankFeedProvider
) {
  const { feed, connection, accountRef } = binding;
  const { companyId, bankAccountId, createdBy, startDate, checkpoint } = feed;
  try {
    // Fetch all pages before opening the transaction or taking a register lock.
    const provider =
      override ?? (await bankFeedProvider(db, companyId, connection));
    const changes = await provider.pull({ accountRef, startDate, checkpoint });
    return await withTriggersDisabled(db, async (tx) => {
      await checkBinding(tx, binding);
      const counts = await importChanges(
        tx,
        companyId,
        createdBy,
        bankAccountId,
        changes,
        feed
      );
      await updateFeed(tx, binding)
        .set({
          history: changes.history,
          checkpoint: changes.nextCheckpoint ?? checkpoint,
          lastSyncedAt: sql`now()`,
          lastError: null
        })
        .executeTakeFirstOrThrow();
      return { status: changes.history, ...counts };
    });
  } catch (error) {
    if (error instanceof BankFeedUnavailable) throw error;
    const reconnect = error instanceof BankFeedLoginRequired;
    // A failed request for the old consent must never pause its replacement.
    await withTriggersDisabled(db, async (tx) => {
      await checkBinding(tx, binding);
      if (reconnect) {
        await tx
          .updateTable("bankFeedConnection")
          .set({
            status: "reconnect",
            updatedBy: createdBy,
            updatedAt: sql`now()`
          })
          .where("companyId", "=", companyId)
          .where("id", "=", connection.id)
          .where("status", "=", "active")
          .returning("id")
          .executeTakeFirstOrThrow();
      }
      await updateFeed(tx, binding)
        .set({
          lastError: reconnect
            ? "Reconnect the bank to resume syncing."
            : SYNC_ERROR
        })
        .executeTakeFirstOrThrow();
    });
    if (reconnect) return { status: "reconnect" as const };
    throw error;
  }
}

/**
 * Pull one mapped account. Only counts and status may leave the job's step.
 * @throws A safe error for retry after an import or provider failure.
 */
export async function syncBankFeed(
  db: Db,
  companyId: string,
  feedId: string,
  options?: { provider?: BankFeedProvider }
) {
  try {
    if (!(await companyHasFeature(companyId, { feature: "INTEGRATIONS" })))
      return { status: "unavailable" as const };
    const binding = await loadBankFeed(db, companyId, feedId);
    return await pullAndCommit(db, binding, options?.provider);
  } catch (error) {
    if (error instanceof BankFeedUnavailable)
      return { status: "unavailable" as const };
    // Inngest persists thrown errors. A raw response or SQL parameter can
    // contain an account number, access token or checkpoint.
    throw new Error(SYNC_ERROR);
  }
}

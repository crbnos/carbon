// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { createHmac } from "node:crypto";
import { getCompanyTimeZone } from "@carbon/database";
import {
  lockBankCutover,
  lockPeriodLifecycle
} from "@carbon/database/accounting-cutover-reads";
import { type KyselyDatabase, withTransaction } from "@carbon/database/client";
import { bankStatementLineMatchStatus } from "@carbon/database/lifecycle";
import { canonicalJson, toInstant } from "@carbon/database/production-record";
import { getAppUrl } from "@carbon/env";
import { ConflictError, RuleError, ValidationError } from "@carbon/errors";
import { datetime } from "@carbon/utils/datetime";
import { type Kysely, sql } from "kysely";
import { createMappingService } from "../accounting/core/external-mapping";
import { requireEntitlement } from "../entitlements.server";
import { PlaidItemGone } from "../plaid/client";
import {
  createPlaidLinkToken,
  exchangePlaidToken,
  isPlaidConfigured,
  PlaidItemMismatch,
  validatePlaidItem
} from "../plaid/provider";
import { companyHasFeature } from "../plan.server";
import {
  accessToken,
  accountRefHash,
  bankFeedProvider,
  isInstalled,
  loadBankFeed,
  plaidWebhook,
  readConnection,
  revokeBankConnections,
  secretName
} from "./connection";
import { removedTransaction } from "./plan";
import { createBankFeedProvider } from "./registry";
import { previewBankFeed } from "./sync";
import { BankFeedUnavailable } from "./types";

export { previewBankFeed, syncBankFeed } from "./sync";
export { bankFeedWebhook, verifyPlaidWebhook } from "../plaid/events.server";

type Db = Kysely<KyselyDatabase>;
type Context = { db: Db; companyId: string; userId: string };
type Mapping = {
  connectionId: string;
  accountRef: string;
  bankAccountId: string;
  startDate: string;
};

const linkIntegration = "plaid";

async function requireInstall(
  db: Db,
  companyId: string,
  integration: string,
  lock = false
) {
  if (!(await isInstalled(db, companyId, integration, lock)))
    throw new RuleError({
      message: "Install the bank integration in Settings first."
    });
}

async function activeConnection(
  { db, companyId }: Context,
  id: string,
  lock = false
) {
  const connection = await readConnection(db, companyId, id, lock);
  await requireInstall(db, companyId, connection.integration, lock);
  if (connection.status !== "active")
    throw new RuleError({ message: "Reconnect the bank before continuing." });
  return connection;
}

/** Only masked, displayable fields cross the page boundary. */
export async function getBankFeeds({ db, companyId }: Context) {
  const [entitled, installed, connections, feeds, reviews] = await Promise.all([
    companyHasFeature(companyId, { feature: "INTEGRATIONS" }),
    isInstalled(db, companyId, linkIntegration),
    db
      .selectFrom("bankFeedConnection")
      .select(["id", "status"])
      .where("companyId", "=", companyId)
      .where("status", "!=", "disconnected")
      .orderBy("createdAt")
      .execute(),
    db
      .selectFrom("bankFeed as f")
      .select([
        "f.id",
        "f.connectionId",
        "f.bankAccountId",
        "f.startDate",
        "f.active",
        "f.history",
        "f.lastSyncedAt",
        "f.lastError"
      ])
      .where("f.companyId", "=", companyId)
      .where(({ or, eb, exists, selectFrom }) =>
        or([
          eb("f.active", "=", true),
          exists(
            selectFrom("bankFeedReview as r")
              .select("r.id")
              .whereRef("r.companyId", "=", "f.companyId")
              .whereRef("r.feedId", "=", "f.id")
              .where("r.resolvedAt", "is", null)
          )
        ])
      )
      .orderBy("f.createdAt")
      .execute(),
    db
      .selectFrom("bankFeedReview as r")
      .leftJoin("bankStatementLine as l", (j) =>
        j
          .onRef("l.companyId", "=", "r.companyId")
          .onRef("l.id", "=", "r.bankStatementLineId")
      )
      .select([
        "r.id",
        "r.feedId",
        "r.reason",
        sql<
          string | null
        >`coalesce(r.observed->>'transactionDate',l."transactionDate"::text)`.as(
          "transactionDate"
        ),
        sql<
          number | null
        >`coalesce((r.observed->>'amount')::numeric,l.amount)`.as("amount"),
        sql<
          string | null
        >`coalesce(r.observed->>'currencyCode',l."currencyCode")`.as(
          "currencyCode"
        )
      ])
      .where("r.companyId", "=", companyId)
      .where("r.resolvedAt", "is", null)
      .orderBy("r.createdAt")
      .execute()
  ]);
  return {
    enabled: entitled && installed,
    configured: isPlaidConfigured(),
    connections,
    // Kysely returns a Date for timestamptz. The drawer expects an ISO string.
    feeds: feeds.map((feed) => ({
      ...feed,
      lastSyncedAt: feed.lastSyncedAt ? toInstant(feed.lastSyncedAt) : null
    })),
    reviews
  };
}

export async function createBankLink(
  ctx: Context,
  input: { origin: string; connectionId?: string }
) {
  const { db, companyId, userId } = ctx;
  await requireEntitlement(companyId, "INTEGRATIONS");
  await requireInstall(db, companyId, linkIntegration);
  const connection = input.connectionId
    ? await readConnection(db, companyId, input.connectionId)
    : null;
  if (connection && connection.integration !== linkIntegration)
    throw new RuleError({
      message: "Choose the original provider to reconnect."
    });
  return createPlaidLinkToken({
    companyId,
    userId,
    webhookUrl: plaidWebhook(input.origin, companyId),
    accessToken: connection
      ? await accessToken(db, companyId, connection)
      : undefined
  });
}

/** A repaired login keeps its cursor only when every bound account still exists. */
async function repairBank({ db, companyId, userId }: Context, id: string) {
  const existing = await readConnection(db, companyId, id);
  if (existing.integration !== linkIntegration)
    throw new RuleError({
      message: "Choose the original provider to reconnect."
    });
  const provider = await bankFeedProvider(db, companyId, existing);
  const accounts = await provider.listAccounts();
  const available = new Set(
    accounts.map((account) => accountRefHash(account.accountRef))
  );
  return withTransaction(db, async (tx) => {
    const current = await readConnection(tx, companyId, id, true);
    await requireInstall(tx, companyId, current.integration, true);
    const feeds = await tx
      .selectFrom("bankFeed")
      .select("accountRefHash")
      .where("companyId", "=", companyId)
      .where("connectionId", "=", id)
      .where("active", "=", true)
      .execute();
    if (
      existing.secretRef !== current.secretRef ||
      feeds.some((f) => !available.has(f.accountRefHash))
    ) {
      throw new RuleError({
        message:
          "The bank changed the available accounts. Unlink the missing accounts and confirm their replacements."
      });
    }
    await tx
      .updateTable("bankFeedConnection")
      .set({
        status: "active",
        validationPending: false,
        updatedBy: userId,
        updatedAt: datetime.timestamp()
      })
      .where("companyId", "=", companyId)
      .where("id", "=", id)
      .execute();
    return id;
  });
}

export async function finishBankLink(
  ctx: Context,
  input: { publicToken?: string; connectionId?: string }
) {
  const { db, companyId, userId } = ctx;
  await requireEntitlement(companyId, "INTEGRATIONS");
  await requireInstall(db, companyId, linkIntegration);
  if (input.connectionId) return repairBank(ctx, input.connectionId);
  if (!input.publicToken)
    throw new ValidationError({ message: "Finish connecting the bank first." });
  const { accessToken: token, itemId } = await exchangePlaidToken(
    input.publicToken
  );
  let validationPending = false;
  try {
    await validatePlaidItem(
      token,
      itemId,
      plaidWebhook(getAppUrl(), companyId)
    );
  } catch (error) {
    // A public token is single-use. Keep interrupted checks recoverable, but
    // never keep or revoke an Item known to belong to another company.
    if (error instanceof PlaidItemMismatch || error instanceof PlaidItemGone)
      throw error;
    validationPending = true;
  }
  let connectionId: string;
  try {
    connectionId = await withTransaction(db, async (tx) => {
      await requireInstall(tx, companyId, linkIntegration, true);
      const { id } = await tx
        .insertInto("bankFeedConnection")
        .values({
          companyId,
          integration: linkIntegration,
          status: validationPending ? "reconnect" : "active",
          validationPending,
          createdBy: userId
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await createMappingService(tx, companyId).link(
        "bankFeedConnection",
        id,
        linkIntegration,
        itemId,
        { createdBy: userId }
      );
      const {
        rows: [secret]
      } = await sql<{ ref: string }>`
        select vault.create_secret(${token}, ${secretName(companyId, id)}, 'Carbon bank feed')::text as ref
      `.execute(tx);
      if (!secret?.ref) throw new Error("Could not store bank consent.");
      await tx
        .updateTable("bankFeedConnection")
        .set({ secretRef: secret.ref })
        .where("companyId", "=", companyId)
        .where("id", "=", id)
        .execute();
      return id;
    });
  } catch {
    // A duplicate exchange must not revoke an existing local connection.
    if (
      !validationPending &&
      !(await createMappingService(db, companyId).getEntityId(
        linkIntegration,
        itemId,
        "bankFeedConnection"
      ))
    )
      await createBankFeedProvider(linkIntegration, token).disconnect();
    throw new RuleError({
      message: "Could not save this bank connection. Connect the bank again."
    });
  }
  if (validationPending)
    throw new RuleError({
      message: "Bank verification is pending. Select Reconnect to retry."
    });
  return connectionId;
}

export async function listBankFeedAccounts(ctx: Context, connectionId: string) {
  await requireEntitlement(ctx.companyId, "INTEGRATIONS");
  const connection = await activeConnection(ctx, connectionId);
  const provider = await bankFeedProvider(ctx.db, ctx.companyId, connection);
  const [accounts, feeds] = await Promise.all([
    provider.listAccounts(),
    ctx.db
      .selectFrom("bankFeed")
      .select("accountRefHash")
      .where("companyId", "=", ctx.companyId)
      .where("connectionId", "=", connectionId)
      .where("active", "=", true)
      .execute()
  ]);
  const used = new Set(feeds.map((f) => f.accountRefHash));
  return accounts.filter((a) => !used.has(accountRefHash(a.accountRef)));
}

async function checkRegister(
  db: Db,
  companyId: string,
  input: Mapping,
  currencyCode: string
) {
  await lockBankCutover(db, companyId);
  const bank = await db
    .selectFrom("bankAccount as b")
    .innerJoin("company as c", "c.id", "b.companyId")
    .innerJoin("currency as cur", (j) =>
      j
        .onRef("cur.companyGroupId", "=", "c.companyGroupId")
        .onRef("cur.code", "=", "c.baseCurrencyCode")
    )
    .select(["b.openingStatementDate", "b.id"])
    .where("b.companyId", "=", companyId)
    .where("b.id", "=", input.bankAccountId)
    .where("b.active", "=", true)
    .where("cur.active", "=", true)
    .where("b.currencyCode", "=", currencyCode)
    .where("cur.code", "=", currencyCode)
    .forUpdate("b")
    .forShare("cur")
    .executeTakeFirst();
  if (!bank)
    throw new ValidationError({
      message:
        "Choose an active register and a bank account in the company’s base currency."
    });
  const today = datetime.today(await getCompanyTimeZone(db, companyId));
  if (
    input.startDate > today.toString() ||
    (bank.openingStatementDate && input.startDate <= bank.openingStatementDate)
  )
    throw new ValidationError({
      message:
        "Choose a start date after the opening statement and no later than today."
    });
  const inUse = await db
    .selectFrom("bankFeed")
    .select("id")
    .where("companyId", "=", companyId)
    .where("active", "=", true)
    .where(({ or, and, eb }) =>
      or([
        eb("bankAccountId", "=", input.bankAccountId),
        and([
          eb("connectionId", "=", input.connectionId),
          eb("accountRefHash", "=", accountRefHash(input.accountRef))
        ])
      ])
    )
    .executeTakeFirst();
  if (inUse)
    throw new ConflictError({
      message: "This bank account or register already has an active feed."
    });
}

// Confirm against a fresh provider response. A user must see changed counts
// or a different handover date before either can start a feed.
async function prepare(ctx: Context, input: Mapping) {
  const { companyId, db } = ctx;
  const connection = await activeConnection(ctx, input.connectionId);
  const token = await accessToken(db, companyId, connection);
  const provider = createBankFeedProvider(connection.integration, token);
  const account = (await provider.listAccounts()).find(
    (a) => a.accountRef === input.accountRef
  );
  if (!account)
    throw new ValidationError({
      message: "Select an account shared by this bank connection."
    });
  const { posted, history } = await provider.pull({
    accountRef: input.accountRef,
    startDate: input.startDate,
    checkpoint: null
  });
  return {
    connection,
    account,
    token,
    history,
    lines: posted.filter((line) => line.transactionDate >= input.startDate)
  };
}

async function preview(
  ctx: Context,
  input: Mapping,
  prepared: Awaited<ReturnType<typeof prepare>>
) {
  const { db, companyId, userId } = ctx;
  const { account, token, history, lines } = prepared;
  const connection = await activeConnection(ctx, input.connectionId, true);
  if (connection.secretRef !== prepared.connection.secretRef)
    throw new RuleError({ message: "Preview this bank account again." });
  await checkRegister(db, companyId, input, account.currencyCode);
  const counts = await previewBankFeed(
    db,
    companyId,
    userId,
    input.bankAccountId,
    lines
  );
  const previewKey = createHmac("sha256", token)
    .update(
      canonicalJson([
        "bank-feed-preview",
        companyId,
        userId,
        connection.id,
        account.accountRef,
        input.bankAccountId,
        input.startDate,
        history,
        counts,
        lines
      ])
    )
    .digest("hex");
  return { ...counts, history, previewKey };
}

export async function previewBankFeedAccount(ctx: Context, input: Mapping) {
  await requireEntitlement(ctx.companyId, "INTEGRATIONS");
  const prepared = await prepare(ctx, input);
  return withTransaction(ctx.db, (tx) =>
    preview({ ...ctx, db: tx }, input, prepared)
  );
}

export async function connectBankFeedAccount(
  ctx: Context,
  input: Mapping & { previewKey: string }
) {
  const { companyId, userId, db } = ctx;
  await requireEntitlement(companyId, "INTEGRATIONS");
  const prepared = await prepare(ctx, input);
  return withTransaction(db, async (tx) => {
    const current = await preview({ ...ctx, db: tx }, input, prepared);
    if (input.previewKey !== current.previewKey)
      throw new ConflictError({
        message:
          "The preview changed. Check the transactions again before connecting."
      });
    const { id } = await tx
      .insertInto("bankFeed")
      .values({
        companyId,
        connectionId: input.connectionId,
        bankAccountId: input.bankAccountId,
        accountRefHash: accountRefHash(input.accountRef),
        startDate: input.startDate,
        createdBy: userId
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await createMappingService(tx, companyId).link(
      "bankFeed",
      id,
      prepared.connection.integration,
      input.accountRef,
      { createdBy: userId }
    );
    return id;
  });
}

export async function requestBankFeedSync(
  { db, companyId }: Context,
  feedId: string
) {
  await requireEntitlement(companyId, "INTEGRATIONS");
  await loadBankFeed(db, companyId, feedId);
}

/** Keep the imported register intact when an account is unlinked. */
export async function unlinkBankFeed(
  { db, companyId, userId }: Context,
  feedId: string
) {
  await withTransaction(db, async (tx) => {
    const feed = await tx
      .selectFrom("bankFeed")
      .select("connectionId")
      .where("companyId", "=", companyId)
      .where("id", "=", feedId)
      .where("active", "=", true)
      .executeTakeFirst();
    if (!feed) throw new BankFeedUnavailable("Bank feed unavailable.");
    const connection = await readConnection(
      tx,
      companyId,
      feed.connectionId,
      true
    );
    await tx
      .updateTable("bankFeed")
      .set({
        active: false,
        checkpoint: null,
        updatedAt: datetime.timestamp(),
        updatedBy: userId
      })
      .where("companyId", "=", companyId)
      .where("id", "=", feedId)
      .execute();
    await createMappingService(tx, companyId).unlink(
      "bankFeed",
      feedId,
      connection.integration
    );
  });
}

export async function disconnectBank(
  { db, companyId, userId }: Context,
  connectionId: string
) {
  const connection = await readConnection(db, companyId, connectionId);
  await revokeBankConnections(db, companyId, connection.integration, {
    connectionId,
    userId
  });
}

/** Exclude a bank withdrawal only while the original charge can still be reviewed. */
async function excludeWithdrawnCharge(
  db: Db,
  companyId: string,
  userId: string,
  review: {
    feedId: string;
    bankStatementLineId: string;
    externalLineHash: string;
  }
) {
  const settings = await lockBankCutover(db, companyId);
  const bank = await db
    .selectFrom("bankFeed as f")
    .innerJoin("bankAccount as b", (j) =>
      j
        .onRef("b.companyId", "=", "f.companyId")
        .onRef("b.id", "=", "f.bankAccountId")
    )
    .select(["b.id", "b.openingStatementDate"])
    .where("f.companyId", "=", companyId)
    .where("f.id", "=", review.feedId)
    .where("b.active", "=", true)
    .forUpdate("b")
    .executeTakeFirstOrThrow();
  const line = await db
    .selectFrom("bankStatementLine")
    .select(["id", "transactionDate"])
    .where("companyId", "=", companyId)
    .where("bankAccountId", "=", bank.id)
    .where("id", "=", review.bankStatementLineId)
    .where("externalLineHash", "=", review.externalLineHash)
    .where("matchStatus", "=", "Unmatched")
    .executeTakeFirst();
  if (
    !line ||
    !bank.openingStatementDate ||
    line.transactionDate <= bank.openingStatementDate
  )
    throw new RuleError({
      message:
        "Only an unmatched transaction after the opening statement can be excluded."
    });
  const periods = await db
    .selectFrom("accountingPeriod")
    .select(["closeStatus", "closedAt"])
    .where("companyId", "=", companyId)
    .where("startDate", "<=", line.transactionDate)
    .where("endDate", ">=", line.transactionDate)
    .forShare()
    .execute();
  if (
    (settings.accountingCutoverDate &&
      (line.transactionDate < settings.accountingCutoverDate ||
        !periods.length)) ||
    periods.some((p) => p.closeStatus !== "Open" || p.closedAt)
  )
    throw new RuleError({
      message: "Reopen the period before excluding this transaction."
    });
  const excluded = await db
    .updateTable("bankStatementLine")
    .set({
      matchStatus: "Excluded",
      updatedBy: userId,
      updatedAt: datetime.timestamp()
    })
    .where("companyId", "=", companyId)
    .where("bankAccountId", "=", bank.id)
    .where("id", "=", line.id)
    .where(
      "matchStatus",
      "in",
      bankStatementLineMatchStatus.from("Excluded", ["Unmatched"])
    )
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom("bankReconciliationMatchStatementLine")
            .select("matchId")
            .where("companyId", "=", companyId)
            .where("bankStatementLineId", "=", line.id)
        )
      )
    )
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom("bankReconciliation")
            .select("id")
            .where("companyId", "=", companyId)
            .where("bankAccountId", "=", bank.id)
            .where("status", "=", "Completed")
            .where("statementDate", ">=", line.transactionDate)
        )
      )
    )
    .returning("id")
    .executeTakeFirst();
  if (!excluded)
    throw new RuleError({
      message:
        "Review the match or completed reconciliation before excluding this transaction."
    });
}

/** Save the review and any exclusion together. Preserve the original statement and ledger. */
export async function resolveBankFeedReview(
  { db, companyId, userId }: Context,
  { reviewId, resolution }: { reviewId: string; resolution: string }
) {
  if (!resolution.trim())
    throw new ValidationError({
      message: "Explain how you resolved the difference."
    });
  await withTransaction(db, async (tx) => {
    await lockPeriodLifecycle(tx, companyId);
    // Sync locks the register before it writes review rows. Do not take a
    // review row lock while waiting for that same register.
    const review = await tx
      .selectFrom("bankFeedReview")
      .select([
        "feedId",
        "reason",
        "observed",
        "bankStatementLineId",
        "externalLineHash"
      ])
      .where("companyId", "=", companyId)
      .where("id", "=", reviewId)
      .where("resolvedAt", "is", null)
      .executeTakeFirst();
    if (!review)
      throw new ConflictError({ message: "This review is no longer open." });
    if (
      review.reason === removedTransaction &&
      review.observed === null &&
      review.bankStatementLineId
    ) {
      await excludeWithdrawnCharge(tx, companyId, userId, {
        ...review,
        bankStatementLineId: review.bankStatementLineId
      });
    }
    const at = datetime.timestamp();
    const updated = await tx
      .updateTable("bankFeedReview")
      .set({
        resolution: resolution.trim(),
        resolvedAt: at,
        updatedBy: userId,
        updatedAt: at
      })
      .where("companyId", "=", companyId)
      .where("id", "=", reviewId)
      .where("resolvedAt", "is", null)
      .returning("id")
      .executeTakeFirst();
    if (!updated)
      throw new ConflictError({ message: "This review is no longer open." });
  });
}

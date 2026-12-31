// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise"}

import { createHash } from "node:crypto";
import { postingOrThrow, registerPostings } from "@carbon/api/postings.server";
import { createMappingService } from "@carbon/ee/accounting";
import {
  type BankFeedChanges,
  type BankFeedLine,
  BankFeedLoginRequired,
  type BankFeedProvider
} from "@carbon/ee/banking";
import {
  previewBankFeed,
  syncBankFeed,
  unlinkBankFeed
} from "@carbon/ee/banking.server";
import { parseDate } from "@internationalized/date";
import { createUnbookedCompany } from "@tests/helpers/accounting-activation";
import { USER } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { systemServiceOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { upsertBankAccount } from "~/modules/accounting/accounting.server";
import { postings } from "~/modules/postings.server";

registerPostings(postings);

const provider = (pull: BankFeedProvider["pull"]): BankFeedProvider => ({
  pull,
  listAccounts: async () => [],
  disconnect: async () => undefined
});

function changes(
  posted: BankFeedLine[],
  overrides: Partial<BankFeedChanges> = {}
): BankFeedChanges {
  return {
    posted,
    removed: [],
    nextCheckpoint: "cursor",
    history: "ready",
    ...overrides
  };
}

async function register(db: Db) {
  const f = await createUnbookedCompany(db);
  const { id: bankAccountId } = (
    await upsertBankAccount(systemServiceOf(f.ctx, f.groupId), {
      glAccountId: f.account("bank"),
      name: "Operating",
      currencyCode: "USD",
      openingStatementDate: f.beforeCutover,
      openingStatementBalance: 0
    })
  ).unwrap();
  const line = {
    externalId: "sample:withdrawal",
    transactionDate: f.today,
    currencyCode: "USD",
    amount: -25.42
  };
  return { ...f, bankAccountId, line };
}

async function fixture(db: Db) {
  const f = await register(db);
  const { companyId, bankAccountId } = f;
  const integration = "plaid";
  const accountRef = `${f.prefix}-account`;
  await db
    .insertInto("companyIntegration")
    .values({ companyId, id: integration, active: true, metadata: {} })
    .execute();
  const { id: connectionId } = await db
    .insertInto("bankFeedConnection")
    .values({ companyId, integration, createdBy: USER })
    .returning("id")
    .executeTakeFirstOrThrow();
  const { id: feedId } = await db
    .insertInto("bankFeed")
    .values({
      companyId,
      connectionId,
      accountRefHash: createHash("sha256").update(accountRef).digest("hex"),
      bankAccountId,
      startDate: f.cutoverDate,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await createMappingService(db, companyId).linkBatch([
    {
      entityType: "bankFeedConnection",
      entityId: connectionId,
      integration,
      externalId: `${f.prefix}-item`
    },
    {
      entityType: "bankFeed",
      entityId: feedId,
      integration,
      externalId: accountRef
    }
  ]);
  const feed = () =>
    db
      .selectFrom("bankFeed")
      .select(["checkpoint", "history", "lastSyncedAt", "lastError"])
      .where("companyId", "=", companyId)
      .where("id", "=", feedId)
      .executeTakeFirstOrThrow();
  const lines = () =>
    db
      .selectFrom("bankStatementLine")
      .select(["id", "amount", "memo"])
      .where("companyId", "=", companyId)
      .where("bankAccountId", "=", bankAccountId)
      .orderBy("amount")
      .execute();
  const sync = (pull: BankFeedProvider["pull"]) =>
    syncBankFeed(db, companyId, feedId, { provider: provider(pull) });
  return { ...f, connectionId, feedId, accountRef, feed, lines, sync };
}

test("the system posting still requires a stable bank transaction ID", async ({
  db
}) => {
  const { bankAccountId, line, ctx } = await register(db);
  await expect(
    postingOrThrow("import-bank-statement-lines", ctx, {
      bankAccountId,
      dryRun: false,
      lines: [{ ...line, externalId: "NONREF" }]
    })
  ).rejects.toMatchObject({ category: "validation" });
});

test("empty bank history still checks the register opening before cutover", async ({
  db
}) => {
  const f = await register(db);
  const invalid = parseDate(f.beforeCutover).subtract({ days: 1 }).toString();
  (
    await upsertBankAccount(systemServiceOf(f.ctx, f.groupId), {
      id: f.bankAccountId,
      glAccountId: f.account("bank"),
      name: "Operating",
      currencyCode: "USD",
      openingStatementDate: invalid,
      openingStatementBalance: 0
    })
  ).unwrap();
  await expect(
    previewBankFeed(db, f.companyId, USER, f.bankAccountId, [])
  ).rejects.toMatchObject({ category: "validation" });
});

test("an active feed waiting for history reserves its opening date until the register is unlinked", async ({
  db
}) => {
  const f = await fixture(db);
  const { id: glAccountId } = await db
    .insertInto("account")
    .values({
      name: "Other bank",
      class: "Asset",
      accountType: "Bank",
      incomeBalance: "Balance Sheet",
      companyGroupId: f.groupId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const { id } = (
    await upsertBankAccount(systemServiceOf(f.ctx, f.groupId), {
      name: "Other bank",
      glAccountId,
      currencyCode: "USD",
      openingStatementBalance: 0,
      openingStatementDate: parseDate(f.beforeCutover)
        .set({ day: 1 })
        .subtract({ days: 1 })
        .toString()
    })
  ).unwrap();
  const preview = () => previewBankFeed(db, f.companyId, USER, id, []);
  await expect(preview()).rejects.toMatchObject({
    category: "validation",
    message:
      "Use the same opening statement date for all bank feeds before accounting cutover."
  });
  await unlinkBankFeed(f.ctx, f.feedId);
  expect(await preview()).toEqual({ imported: 0, skipped: 0, review: 0 });
});

test("preview writes nothing and a refusal on line 501 rolls back both batches and the checkpoint", async ({
  db
}) => {
  const f = await fixture(db);
  const posted = Array.from({ length: 501 }, (_, i) => ({
    ...f.line,
    externalId: `bank:${i}`
  }));
  expect(
    await previewBankFeed(db, f.companyId, USER, f.bankAccountId, posted)
  ).toEqual({ imported: 501, skipped: 0, review: 0 });
  expect(await f.lines()).toEqual([]);
  const broken = [...posted.slice(0, 500), { ...posted[500]!, amount: 0 }];
  await expect(f.sync(async () => changes(broken))).rejects.toThrow();
  expect(await f.lines()).toEqual([]);
  expect(await f.feed()).toMatchObject({
    checkpoint: null,
    lastSyncedAt: null,
    history: "waiting"
  });
  expect(await f.sync(async () => changes(posted))).toEqual({
    status: "ready",
    imported: 501,
    skipped: 0,
    review: 0
  });
  expect(await f.feed()).toMatchObject({
    checkpoint: "cursor",
    lastError: null
  });
  expect(
    await db
      .selectFrom("bankStatement")
      .select(["format", "statementSource", "importedLineCount"])
      .where("companyId", "=", f.companyId)
      .orderBy("importedLineCount")
      .execute()
  ).toEqual([
    { format: "API", statementSource: "Feed", importedLineCount: 1 },
    { format: "API", statementSource: "Feed", importedLineCount: 500 }
  ]);
  expect(
    await db
      .selectFrom("journal")
      .select("id")
      .where("companyId", "=", f.companyId)
      .execute()
  ).toEqual([]);
});

test("a cursor feed waits for history and keeps corrections and removals for review once", async ({
  db
}) => {
  const f = await fixture(db);
  await f.sync(async () =>
    changes([], { history: "waiting", nextCheckpoint: null })
  );
  expect(await f.feed()).toMatchObject({
    history: "waiting",
    checkpoint: null
  });
  const other = { ...f.line, externalId: "bank:other", amount: 50 };
  await f.sync(async (input) => {
    expect(input).toEqual({
      startDate: f.cutoverDate,
      accountRef: f.accountRef,
      checkpoint: null
    });
    return changes(
      [
        f.line,
        other,
        { ...other, externalId: "old", transactionDate: f.beforeCutover }
      ],
      { history: "partial" }
    );
  });
  expect(await f.feed()).toMatchObject({
    history: "partial",
    checkpoint: "cursor"
  });
  const initial = await f.lines();
  expect(initial).toMatchObject([
    { amount: -25.42, memo: null },
    { amount: 50 }
  ]);
  const modified = { ...f.line, memo: "Corrected" };
  const clean = { ...other, externalId: "bank:new", amount: 100 };
  const update = changes([modified, clean], {
    removed: ["unknown-authorization", other.externalId],
    nextCheckpoint: "cursor-2"
  });
  expect(
    await previewBankFeed(db, f.companyId, USER, f.bankAccountId, update.posted)
  ).toEqual({ imported: 1, skipped: 0, review: 1 });
  expect(
    await f.sync(async ({ checkpoint }) => {
      expect(checkpoint).toBe("cursor");
      return update;
    })
  ).toEqual({ status: "ready", imported: 1, skipped: 0, review: 2 });
  expect(await f.sync(async () => update)).toEqual({
    status: "ready",
    imported: 0,
    skipped: 1,
    review: 0
  });
  expect(await f.feed()).toMatchObject({
    history: "ready",
    checkpoint: "cursor-2"
  });
  expect(await f.lines()).toMatchObject([...initial, { amount: 100 }]);
  const reviews = await db
    .selectFrom("bankFeedReview")
    .select(["bankStatementLineId", "observed", "resolvedAt"])
    .where("companyId", "=", f.companyId)
    .where("feedId", "=", f.feedId)
    .execute();
  expect(reviews).toHaveLength(2);
  expect(reviews).toContainEqual(
    expect.objectContaining({
      bankStatementLineId: initial[0]!.id,
      observed: expect.objectContaining(modified),
      resolvedAt: null
    })
  );
  expect(reviews).toContainEqual({
    bankStatementLineId: initial[1]!.id,
    observed: null,
    resolvedAt: null
  });
});

test("overlapping date windows skip exact replays and a missing transaction never implies removal", async ({
  db
}) => {
  const f = await fixture(db);
  const bank = [f.line];
  const pull: BankFeedProvider["pull"] = async ({ checkpoint, startDate }) => {
    const from = checkpoint
      ? parseDate(checkpoint).subtract({ days: 7 }).toString()
      : startDate;
    return changes(
      bank.filter((line) => line.transactionDate >= from),
      { nextCheckpoint: f.today }
    );
  };
  expect(await f.sync(pull)).toMatchObject({ imported: 1 });
  bank.push({ ...f.line, externalId: "other", amount: 10 });
  expect(await f.sync(pull)).toMatchObject({ skipped: 1, imported: 1 });
  bank.shift();
  expect(await f.sync(pull)).toMatchObject({
    skipped: 1,
    imported: 0,
    review: 0
  });
  expect(await f.lines()).toMatchObject([{ amount: -25.42 }, { amount: 10 }]);
  expect(await f.feed()).toMatchObject({ checkpoint: f.today });
});

test("a feed from another company or disabled during the pull cannot import a transaction", async ({
  db,
  otherCompany
}) => {
  const f = await fixture(db);
  const unexpected = provider(async () => {
    throw new Error("Another company reached the bank");
  });
  expect(
    await syncBankFeed(db, otherCompany.companyId, f.feedId, {
      provider: unexpected
    })
  ).toEqual({ status: "unavailable" });
  expect(
    await f.sync(async () => {
      await unlinkBankFeed(f.ctx, f.feedId);
      return changes([f.line]);
    })
  ).toEqual({ status: "unavailable" });
  expect(await f.lines()).toEqual([]);
  expect(await f.feed()).toMatchObject({
    checkpoint: null,
    lastSyncedAt: null
  });
});

test("a pull cannot replace a newer checkpoint with an older one", async ({
  db
}) => {
  const f = await fixture(db);
  expect(
    await f.sync(async () => {
      await f.sync(async () => changes([f.line], { nextCheckpoint: "newer" }));
      return changes([{ ...f.line, externalId: "stale" }]);
    })
  ).toEqual({ status: "unavailable" });
  expect(await f.feed()).toMatchObject({ checkpoint: "newer" });
  expect(await f.lines()).toHaveLength(1);
});

test("provider errors preserve the cursor, hide details and pause the consent only for lost access", async ({
  db
}) => {
  const f = await fixture(db);
  await f.sync(async () => changes([f.line]));
  await expect(
    f.sync(async () => {
      throw new Error("private bank details");
    })
  ).rejects.toThrow("The bank feed could not sync.");
  expect(await f.feed()).toMatchObject({
    checkpoint: "cursor",
    lastError: "The bank feed could not sync."
  });
  expect(
    await f.sync(async () => {
      throw new BankFeedLoginRequired();
    })
  ).toEqual({ status: "reconnect" });
  expect(await f.sync(async () => changes([]))).toEqual({
    status: "unavailable"
  });
  expect(await f.feed()).toMatchObject({ checkpoint: "cursor" });
  expect(
    await db
      .selectFrom("bankFeedConnection")
      .select("status")
      .where("companyId", "=", f.companyId)
      .where("id", "=", f.connectionId)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "reconnect" });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// @vitest-environment-options {"CARBON_EDITION":"enterprise","PLAID_CLIENT_ID":"client","PLAID_SECRET":"fixture","PLAID_ENV":"sandbox"}

import { registerPostings } from "@carbon/api/postings.server";
import { saveOpeningTrialBalance } from "@carbon/database/accounting-cutover-reads";
import { getIntegrationIdsByRole } from "@carbon/ee";
import {
  connectBankFeedAccount,
  createBankLink,
  disconnectBank,
  finishBankLink,
  getBankFeeds,
  listBankFeedAccounts,
  previewBankFeedAccount,
  requestBankFeedSync,
  resolveBankFeedReview,
  syncBankFeed,
  unlinkBankFeed,
  bankFeedWebhook
} from "@carbon/ee/banking.server";
import { getIntegrationServerHooks } from "@carbon/ee/hooks.server";
import { getAppUrl } from "@carbon/env";
import { createUnbookedCompany } from "@tests/helpers/accounting-activation";
import { callersOf } from "@tests/helpers/callers";
import { seedBatch } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { systemServiceOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { afterEach, vi } from "vitest";
import {
  completeBankReconciliation,
  createBankReconciliation,
  getBankReconciliation,
  getCutoverReadiness,
  upsertBankAccount
} from "~/modules/accounting/accounting.server";
import { postings } from "~/modules/postings.server";

registerPostings(postings);
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function bankFixture(db: Db) {
  const f = await createUnbookedCompany(db);
  const { companyId, ctx } = f;
  const { id: bankAccountId } = (
    await upsertBankAccount(systemServiceOf(ctx, f.groupId), {
      glAccountId: f.account("bank"),
      name: "Operating",
      currencyCode: "USD",
      openingStatementDate: f.beforeCutover,
      openingStatementBalance: 0
    })
  ).unwrap();
  await db
    .insertInto("companyIntegration")
    .values({ companyId, id: "plaid", active: true })
    .execute();
  const webhook = `${getAppUrl()}/api/webhook/plaid/${companyId}`;
  const itemId = f.prefix + "-item";
  const accountRef = f.prefix + "-account";
  const calls: string[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    const endpoint = new URL(String(url)).pathname;
    calls.push(endpoint);
    const body = JSON.parse(String(init?.body));
    switch (endpoint) {
      case "/link/token/create":
        expect(body.webhook).toBe(webhook);
        return Response.json({ link_token: "link" });
      case "/item/public_token/exchange":
        return Response.json({
          access_token: "fixture-access",
          item_id: itemId
        });
      case "/item/get":
        return Response.json({ item: { item_id: itemId, webhook } });
      case "/accounts/get":
        expect(body.access_token).toBe("fixture-access");
        return Response.json({
          accounts: [
            {
              account_id: accountRef,
              name: "Checking",
              mask: "1234",
              type: "depository",
              balances: { iso_currency_code: "USD" }
            }
          ]
        });
      case "/transactions/sync":
        return Response.json({
          added: [
            {
              transaction_id: "fixture-transaction",
              account_id: accountRef,
              date: f.today,
              amount: 15,
              iso_currency_code: "USD",
              name: "Cafe",
              pending: false
            }
          ],
          modified: [],
          removed: [],
          has_more: false,
          next_cursor: "fixture-cursor",
          transactions_update_status: "HISTORICAL_UPDATE_COMPLETE"
        });
      case "/item/remove":
        return Response.json({ request_id: "fixture-remove" });
      default:
        throw new Error("Unexpected request in banking fixture");
    }
  });
  expect(await createBankLink(ctx, { origin: getAppUrl() })).toBe("link");
  return { ...f, bankAccountId, accountRef, calls, itemId };
}

async function setup(db: Db) {
  const f = await bankFixture(db);
  const { ctx, bankAccountId, accountRef } = f;
  const connectionId = await finishBankLink(ctx, {
    publicToken: "fixture-public"
  });
  const mapping = {
    connectionId,
    accountRef,
    bankAccountId,
    startDate: f.today
  };
  return { ...f, mapping };
}

async function startFeed(db: Db, f: Awaited<ReturnType<typeof setup>>) {
  const { ctx, mapping, companyId } = f;
  const { previewKey } = await previewBankFeedAccount(ctx, mapping);
  const feedId = await connectBankFeedAccount(ctx, { ...mapping, previewKey });
  expect(await syncBankFeed(db, companyId, feedId)).toMatchObject({
    status: "ready",
    imported: 1
  });
  return feedId;
}

test("a withdrawn unmatched charge needs an open period and an audited review before a zero reconciliation", async ({
  db
}) => {
  const f = await setup(db);
  const { ctx, companyId, cutoverDate, today, bankAccountId, mapping } = f;
  const system = systemServiceOf(ctx, f.groupId);
  await seedBatch({ db }, async (tx) => {
    await tx
      .updateTable("companySettings")
      .set({ accountingCutoverDate: cutoverDate })
      .where("id", "=", companyId)
      .execute();
    await tx
      .insertInto("sequence")
      .values({
        table: "bankReconciliation",
        name: "Bank Reconciliation",
        prefix: "BR-",
        companyId
      })
      .execute();
    await tx
      .insertInto("accountingPeriod")
      .values({
        startDate: cutoverDate,
        endDate: today,
        status: "Active",
        companyId,
        createdBy: ctx.userId
      })
      .execute();
  });
  const feedId = await startFeed(db, f);
  vi.mocked(fetch).mockResolvedValueOnce(
    Response.json({
      added: [],
      modified: [],
      removed: [
        {
          transaction_id: "fixture-transaction",
          account_id: mapping.accountRef
        }
      ],
      has_more: false,
      next_cursor: "next",
      transactions_update_status: "HISTORICAL_UPDATE_COMPLETE"
    })
  );
  expect(await syncBankFeed(db, companyId, feedId)).toMatchObject({
    review: 1
  });
  const [review] = (await getBankFeeds(ctx)).reviews;
  const resolution = {
    reviewId: review!.id,
    resolution: "Bank withdrew the charge without an offset."
  };
  const period = (closeStatus: "Closed" | "Locked" | "Open") =>
    db
      .updateTable("accountingPeriod")
      .set({ closeStatus })
      .where("companyId", "=", companyId)
      .where("endDate", "=", today)
      .execute();
  await period("Closed");
  await expect(resolveBankFeedReview(ctx, resolution)).rejects.toThrow();
  await period("Locked");
  await expect(resolveBankFeedReview(ctx, resolution)).rejects.toThrow();
  await period("Open");
  expect((await getBankFeeds(ctx)).reviews).toHaveLength(1);
  const { id } = (
    await createBankReconciliation(system, {
      bankAccountId,
      statementDate: today,
      endingStatementBalance: 0
    })
  ).unwrap();
  const key = { bankAccountId, id };
  expect(await completeBankReconciliation(system, key)).toBeRefused("Rule");
  await resolveBankFeedReview(ctx, resolution);
  await expect(resolveBankFeedReview(ctx, resolution)).rejects.toThrow();
  expect((await getBankFeeds(ctx)).reviews).toEqual([]);
  expect(
    await db
      .selectFrom("bankFeedReview as r")
      .innerJoin("bankStatementLine as l", (j) =>
        j
          .onRef("l.id", "=", "r.bankStatementLineId")
          .onRef("l.companyId", "=", "r.companyId")
      )
      .select(["l.amount", "l.matchStatus", "r.resolution", "r.updatedBy"])
      .where("r.companyId", "=", companyId)
      .where("r.id", "=", review!.id)
      .executeTakeFirstOrThrow()
  ).toEqual({
    amount: -15,
    matchStatus: "Excluded",
    resolution: resolution.resolution,
    updatedBy: ctx.userId
  });
  expect((await getBankReconciliation(system, key)).unwrap()).toMatchObject({
    summary: { bookVariance: 0, difference: 0 },
    journalLines: [],
    statementLines: []
  });
  (await completeBankReconciliation(system, key)).unwrap();
});

test("an expired opening only covers an unlinked feed with Full rights and an exact replacement balance", async ({
  db,
  client
}) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime("2026-09-29T18:00:00Z");
  const f = await setup(db);
  const { ctx, mapping, bankAccountId, companyId } = f;
  const system = systemServiceOf(ctx, f.groupId);
  const feedId = await startFeed(db, f);
  vi.setSystemTime("2027-01-01T18:00:00Z");
  const input = {
    id: bankAccountId,
    glAccountId: f.account("bank"),
    name: "Operating",
    currencyCode: "USD",
    openingStatementDate: "2026-09-30",
    openingStatementBalance: -15
  };
  expect(await upsertBankAccount(system, input)).toBeRefused("Rule");
  await unlinkBankFeed(ctx, feedId);
  await disconnectBank(ctx, mapping.connectionId);
  const editor = callersOf(f, client).employee({
    "accounting.companyBankAccounts": ["view", "create", "update"],
    "accounting.bankReconciliation": ["view", "create", "update"]
  });
  expect(await upsertBankAccount(editor, input)).toBeRefused("Forbidden");
  expect(
    await upsertBankAccount(system, {
      ...input,
      openingStatementBalance: -14.99
    })
  ).toBeRefused("Rule");
  (await upsertBankAccount(system, input)).unwrap();
  const evidence = () =>
    db
      .selectFrom("bankStatementLine")
      .select([
        "amount",
        "matchStatus",
        "openingCoverage",
        "updatedAt",
        "updatedBy"
      ])
      .where("companyId", "=", companyId)
      .where("bankAccountId", "=", bankAccountId)
      .executeTakeFirstOrThrow();
  const covered = await evidence();
  expect(covered).toMatchObject({
    amount: -15,
    matchStatus: "Excluded",
    openingCoverage: {
      previousDate: f.beforeCutover,
      previousBalance: 0,
      statementDate: input.openingStatementDate,
      statementBalance: -15,
      coveredBy: system.auditUserId,
      coveredAt: expect.any(String)
    }
  });
  await saveOpeningTrialBalance(db, {
    companyId,
    cutoverDate: "2026-10-01",
    userId: ctx.userId,
    lines: [
      { accountId: f.account("bank"), credit: 15, debit: 0 },
      { accountId: f.account("retained-earnings"), credit: 0, debit: 15 }
    ]
  });
  const result = (
    await getCutoverReadiness(system, { cutoverDate: "2026-10-01" })
  ).unwrap();
  expect(result.checks.find((c) => c.key === "cutover-date")?.passed).toBe(
    true
  );
  expect(result.bankOpening.passed).toBe(true);
  const connectionId = await finishBankLink(ctx, { publicToken: "relink" });
  const relink = { ...mapping, connectionId, startDate: "2026-10-01" };
  const preview = await previewBankFeedAccount(ctx, relink);
  const next = await connectBankFeedAccount(ctx, {
    ...relink,
    previewKey: preview.previewKey
  });
  vi.mocked(fetch).mockResolvedValueOnce(
    Response.json({
      added: [],
      modified: [],
      removed: [
        {
          transaction_id: "fixture-transaction",
          account_id: mapping.accountRef
        }
      ],
      has_more: false,
      next_cursor: "removed",
      transactions_update_status: "HISTORICAL_UPDATE_COMPLETE"
    })
  );
  expect(await syncBankFeed(db, companyId, next)).toMatchObject({ review: 1 });
  const [review] = (await getBankFeeds(ctx)).reviews;
  expect(review!.reason).toMatch(/opening statement/);
  await resolveBankFeedReview(ctx, {
    reviewId: review!.id,
    resolution: "Checked the original statement. No balance change."
  });
  expect(await evidence()).toEqual(covered);
});

test("an interrupted Item check keeps consent paused until ownership is proven for repair or removal", async ({
  db
}) => {
  const { ctx, itemId, calls } = await bankFixture(db);
  const exchange = () =>
    Response.json({ access_token: "fixture-access", item_id: itemId });
  const mismatch = () =>
    Response.json({
      item: { item_id: itemId, webhook: "https://other.example" }
    });
  vi.mocked(fetch)
    .mockResolvedValueOnce(exchange())
    .mockResolvedValueOnce(mismatch());
  await expect(
    finishBankLink(ctx, { publicToken: "wrong-company" })
  ).rejects.toThrow();
  expect((await getBankFeeds(ctx)).connections).toEqual([]);
  vi.mocked(fetch)
    .mockResolvedValueOnce(exchange())
    .mockResolvedValueOnce(
      Response.json({ error_code: "INTERNAL_SERVER_ERROR" }, { status: 503 })
    );
  await expect(
    finishBankLink(ctx, { publicToken: "outage" })
  ).rejects.toThrow();
  const { connections } = await getBankFeeds(ctx);
  expect(connections).toEqual([
    { id: expect.any(String), status: "reconnect" }
  ]);
  const connectionId = connections[0]!.id;
  await expect(listBankFeedAccounts(ctx, connectionId)).rejects.toThrow();
  vi.mocked(fetch).mockResolvedValueOnce(mismatch());
  await expect(
    createBankLink(ctx, { origin: getAppUrl(), connectionId })
  ).rejects.toThrow();
  vi.mocked(fetch).mockResolvedValueOnce(mismatch());
  await expect(finishBankLink(ctx, { connectionId })).rejects.toThrow();
  vi.mocked(fetch).mockResolvedValueOnce(mismatch());
  await expect(disconnectBank(ctx, connectionId)).rejects.toThrow();
  expect(calls).toEqual(["/link/token/create"]);
  await finishBankLink(ctx, { connectionId });
  expect(calls.slice(-2)).toEqual(["/item/get", "/accounts/get"]);
  expect((await getBankFeeds(ctx)).connections).toEqual([
    { id: connectionId, status: "active" }
  ]);
  await disconnectBank(ctx, connectionId);
  expect(calls.at(-1)).toBe("/item/remove");
});

test("banking installs coexist with each other, spend and accounting", async ({
  db
}) => {
  const { companyId, prefix } = await createUnbookedCompany(db);
  expect(getIntegrationIdsByRole("banking")).toContain("plaid");
  expect(getIntegrationIdsByRole("accounting")).not.toContain("plaid");
  await db
    .insertInto("integration")
    .values({ id: prefix, jsonschema: {}, providerRole: "banking" })
    .execute();
  await db
    .insertInto("companyIntegration")
    .values(
      ["plaid", prefix, "ramp", "xero"].map((id) => ({
        companyId,
        id,
        active: true
      }))
    )
    .execute();
});

test("a consent stays in Vault and a confirmed preview starts with no checkpoint or postings", async ({
  db
}) => {
  const { ctx, mapping, companyId, calls } = await setup(db);
  const { connectionId } = mapping;
  const other = await createUnbookedCompany(db);
  await expect(listBankFeedAccounts(other.ctx, connectionId)).rejects.toThrow();
  const [account] = await listBankFeedAccounts(ctx, connectionId);
  expect(account).toMatchObject({ name: "Checking", mask: "1234" });
  await expect(
    previewBankFeedAccount(ctx, { ...mapping, accountRef: "unapproved" })
  ).rejects.toThrow();
  const preview = await previewBankFeedAccount(ctx, mapping);
  expect(preview).toMatchObject({
    imported: 1,
    skipped: 0,
    review: 0,
    history: "ready"
  });
  await expect(
    connectBankFeedAccount(ctx, { ...mapping, previewKey: "unconfirmed" })
  ).rejects.toThrow();
  expect((await getBankFeeds(ctx)).feeds).toEqual([]);
  const feedId = await connectBankFeedAccount(ctx, {
    ...mapping,
    previewKey: preview.previewKey
  });
  const feed = await db
    .selectFrom("bankFeed")
    .selectAll()
    .where("companyId", "=", companyId)
    .where("id", "=", feedId)
    .executeTakeFirstOrThrow();
  expect(feed.checkpoint).toBeNull();
  expect(
    await db
      .selectFrom("bankStatementLine")
      .select("id")
      .where("companyId", "=", companyId)
      .execute()
  ).toEqual([]);
  expect(JSON.stringify(await getBankFeeds(ctx))).not.toContain(
    "fixture-access"
  );
  await expect(
    connectBankFeedAccount(ctx, { ...mapping, previewKey: preview.previewKey })
  ).rejects.toThrow();
  await requestBankFeedSync(ctx, feedId);
  await expect(requestBankFeedSync(other.ctx, feedId)).rejects.toThrow();
  const review = await db
    .insertInto("bankFeedReview")
    .values({
      companyId,
      feedId,
      externalLineHash: "a",
      fingerprint: "b",
      reason: "Changed",
      createdBy: ctx.userId
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const response = {
    reviewId: review.id,
    resolution: "Verified the bank statement."
  };
  await expect(resolveBankFeedReview(other.ctx, response)).rejects.toThrow();
  await resolveBankFeedReview(ctx, response);
  await expect(resolveBankFeedReview(ctx, response)).rejects.toThrow();
  expect((await getBankFeeds(ctx)).reviews).toEqual([]);
  await unlinkBankFeed(ctx, feedId);
  await expect(requestBankFeedSync(ctx, feedId)).rejects.toThrow();
  expect(calls).not.toContain("/item/remove");
  expect(await listBankFeedAccounts(ctx, connectionId)).toHaveLength(1);
  const name = `bank-feed:${companyId}:${connectionId}`;
  const secrets = () =>
    sql`select id from vault.secrets where name = ${name}`.execute(db);
  expect((await secrets()).rows).toHaveLength(1);
  await disconnectBank(ctx, connectionId);
  expect(calls).toContain("/item/remove");
  expect((await secrets()).rows).toHaveLength(0);
  expect((await getBankFeeds(ctx)).connections).toEqual([]);
});

test("Plaid feeds the statement importer once and a failed revocation pauses pulls until removal succeeds", async ({
  db
}) => {
  const { ctx, companyId, mapping } = await setup(db);
  const { previewKey } = await previewBankFeedAccount(ctx, mapping);
  const feedId = await connectBankFeedAccount(ctx, { ...mapping, previewKey });
  const sync = () => syncBankFeed(db, companyId, feedId);
  const lastSync = async () =>
    (await getBankFeeds(ctx)).feeds.find((feed) => feed.id === feedId)
      ?.lastSyncedAt;
  expect(await lastSync()).toBeNull();
  expect(await sync()).toEqual({
    status: "ready",
    imported: 1,
    skipped: 0,
    review: 0
  });
  // The drawer reads this again after a refresh and expects an ISO instant.
  expect(await lastSync()).toMatch(/T.*Z$/);
  expect(await sync()).toEqual({
    status: "ready",
    imported: 0,
    skipped: 1,
    review: 0
  });
  const statements = () =>
    db
      .selectFrom("bankStatement as s")
      .innerJoin("bankStatementLine as l", (j) =>
        j
          .onRef("l.companyId", "=", "s.companyId")
          .onRef("l.bankStatementId", "=", "s.id")
      )
      .select(["s.statementSource", "l.amount", "l.memo"])
      .where("s.companyId", "=", companyId)
      .where("s.bankAccountId", "=", mapping.bankAccountId)
      .execute();
  // Plaid's positive $15 is a withdrawal on the actual register.
  const expected = [{ statementSource: "Feed", amount: -15, memo: "Cafe" }];
  expect(await statements()).toEqual(expected);
  vi.mocked(fetch).mockRejectedValueOnce(new Error("Bank offline"));
  await expect(disconnectBank(ctx, mapping.connectionId)).rejects.toThrow();
  expect(await sync()).toEqual({ status: "unavailable" });
  expect((await getBankFeeds(ctx)).connections).toEqual([
    { id: mapping.connectionId, status: "reconnect" }
  ]);
  await disconnectBank(ctx, mapping.connectionId);
  expect(await statements()).toEqual(expected);
});

test("uninstalling Plaid revokes consent even after the integration has been disabled", async ({
  db
}) => {
  const { ctx, companyId, calls } = await setup(db);
  const hooks = getIntegrationServerHooks("plaid");
  expect(await hooks?.onHealthcheck?.(companyId, {})).toEqual({
    healthy: true
  });
  await db
    .updateTable("companyIntegration")
    .set({ active: false })
    .where("companyId", "=", companyId)
    .where("id", "=", "plaid")
    .execute();
  await hooks?.onUninstall?.(companyId);
  expect(calls).toContain("/item/remove");
  expect((await getBankFeeds(ctx)).connections).toEqual([]);
});

test("a bank webhook can only wake an active binding in the consent's company", async ({
  db
}) => {
  const { ctx, mapping, companyId, itemId } = await setup(db);
  const { previewKey } = await previewBankFeedAccount(ctx, mapping);
  const feedId = await connectBankFeedAccount(ctx, { ...mapping, previewKey });
  const event = {
    item_id: itemId,
    webhook_type: "TRANSACTIONS",
    webhook_code: "SYNC_UPDATES_AVAILABLE"
  };
  expect(await bankFeedWebhook(db, companyId, event)).toEqual([feedId]);
  expect(
    await bankFeedWebhook(db, companyId, { ...event, item_id: "another" })
  ).toEqual([]);
  expect(await bankFeedWebhook(db, "another", event)).toEqual([]);
  await bankFeedWebhook(db, companyId, {
    ...event,
    webhook_type: "ITEM",
    webhook_code: "ERROR",
    error: { error_code: "ITEM_LOGIN_REQUIRED" }
  });
  expect(await bankFeedWebhook(db, companyId, event)).toEqual([]);
  expect((await getBankFeeds(ctx)).connections[0].status).toBe("reconnect");
  await finishBankLink(ctx, { connectionId: mapping.connectionId });
  expect(await bankFeedWebhook(db, companyId, event)).toEqual([feedId]);
  await disconnectBank(ctx, mapping.connectionId);
  expect(await bankFeedWebhook(db, companyId, event)).toEqual([]);
});

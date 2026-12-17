// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Accounting sync against a live local database when an attempt dies or its
// response is lost: the real drain, consolidation and reconcile code, with the
// provider faked at the network.
//
// The fake Xero keeps the documents it created, so a second create is visible,
// and honours an `Idempotency-Key` for six minutes, as Xero does. Its clock
// moves only when a test moves it: a Retry or a stale reclaim comes ten or
// more minutes after the first attempt, past that window. The fake QuickBooks
// keeps its customers and answers a repeated `requestid` with the first
// create's response, as Intuit does. Ledger rows go
// through the local PostgREST, as in production, so each test commits its rows
// under a company of its own, which the run's teardown removes.

import type { Database } from "@carbon/database";
import {
  enqueueSyncOperation,
  getProviderIntegration,
  getSyncOperationsByIds,
  ProviderID,
  type QboProvider,
  recreateDeletedRemote,
  type SyncOperation,
  transitionOperation,
  type XeroProvider
} from "@carbon/ee/accounting";
import { buildIntegrationTopology } from "@carbon/ee/sync";
import { datetime } from "@carbon/utils/datetime";
import { consolidateIntegration } from "@packages/jobs/src/inngest/functions/integrations/accounting-consolidation";
import { drainSyncOperations } from "@packages/jobs/src/inngest/functions/integrations/accounting-sync-operations";
import { reconcileEntities } from "@packages/jobs/src/inngest/functions/integrations/reconcile-executor";
import { createClient } from "@supabase/supabase-js";
import { insertCompany, newCompany, seedBatch } from "@tests/helpers/company";
import { type Db } from "@tests/helpers/database";
import { localEnv } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import { afterAll, describe, vi } from "vitest";

const realFetch = globalThis.fetch;
/** When set and it returns true for a request, the ledger client's request fails as a 500. */
let failLedgerRequest: ((url: string, init: RequestInit) => boolean) | null =
  null;
function ledgerFetch(input: RequestInfo | URL, init?: RequestInit) {
  const url = typeof input === "string" ? input : input.toString();
  if (failLedgerRequest?.(url, init ?? {})) {
    return Promise.resolve(
      new Response(JSON.stringify({ message: "connection reset" }), {
        status: 500,
        headers: { "content-type": "application/json" }
      })
    );
  }
  return realFetch(input, init);
}
const MINUTE = 60_000;
/** Xero keeps an Idempotency-Key for six minutes. */
const XERO_KEY_WINDOW_MS = 6 * MINUTE;

type Fate = "deliver" | "lose" | "hold";
type Json = Record<string, unknown>;

/** Xero's `where` as Carbon writes it: `Field=="value"` clauses joined by one AND or OR. */
function matchesWhere(document: Json, where: string | null): boolean {
  if (!where) return true;
  const joiner = where.includes(" OR ") ? " OR " : " AND ";
  const clauses = where.split(joiner).map((clause) => {
    const match = clause.trim().match(/^(\w+)==(".*")$/);
    if (!match?.[1] || !match[2]) throw new Error(`fake Xero: where ${clause}`);
    return document[match[1]] === JSON.parse(match[2]);
  });
  return joiner === " OR " ? clauses.some(Boolean) : clauses.every(Boolean);
}

/**
 * Xero at the HTTP boundary: manual journals and contacts it stores, the
 * Idempotency-Key replay, and a fate for the next create's response.
 */
class FakeXero {
  now = 0;
  journals: Json[] = [];
  contacts: Json[] = [];
  /** Every request, as `METHOD /path`. */
  requests: string[] = [];
  private keys = new Map<string, { at: number; body: Json }>();
  private fates: Fate[] = [];
  private held: Array<(status: number) => void> = [];
  private heldWaiters: Array<() => void> = [];
  private sequence = 0;
  /** Writes Xero takes before it answers 429; `Infinity` lifts the limit. */
  writesBeforeLimit = Number.POSITIVE_INFINITY;
  private writes = 0;

  /** The fate of the next create; later creates are delivered. */
  next(...fates: Fate[]) {
    this.fates.push(...fates);
  }

  /** Resolves once a create's response is being held. */
  async heldCreate(): Promise<void> {
    if (this.held.length > 0) return;
    await new Promise<void>((resolve) => this.heldWaiters.push(resolve));
  }

  /** Answer the held create with this status. */
  release(status: number) {
    const answer = this.held.shift();
    if (!answer) throw new Error("fake Xero: no held create");
    answer(status);
  }

  async handle(url: URL, init: RequestInit): Promise<Response> {
    const method = (init.method ?? "GET").toUpperCase();
    const path = url.pathname.replace("/api.xro/2.0", "");
    const where = url.searchParams.get("where");
    this.requests.push(`${method} ${path}`);
    if (method !== "GET" && this.writes++ >= this.writesBeforeLimit) {
      return new Response(JSON.stringify({ Title: "Rate limit exceeded" }), {
        status: 429,
        headers: { "content-type": "application/json", "Retry-After": "60" }
      });
    }
    if (method === "GET" && path === "/Organisation") {
      return json({ Organisations: [{ Name: "Fake" }] });
    }
    const journalById = path.match(/^\/ManualJournals\/([^/]+)$/);
    if (method === "GET" && journalById) {
      const journal = this.journals.find(
        (j) => j.ManualJournalID === journalById[1]
      );
      return journal
        ? json({ ManualJournals: [journal] })
        : json({ Message: "Not found" }, 404);
    }
    if (method === "GET" && path === "/ManualJournals") {
      return json({
        ManualJournals: this.journals.filter((j) => matchesWhere(j, where))
      });
    }
    if (method === "GET" && path === "/Contacts") {
      return json({
        Contacts: this.contacts.filter((c) => matchesWhere(c, where))
      });
    }
    if ((method === "POST" || method === "PUT") && path === "/ManualJournals") {
      const [journal] = (JSON.parse(String(init.body)) as Json)
        .ManualJournals as Json[];
      return this.write(
        "ManualJournals",
        "ManualJournalID",
        this.journals,
        journal!,
        init
      );
    }
    if (method === "POST" && path === "/Contacts") {
      const [contact] = (JSON.parse(String(init.body)) as Json)
        .Contacts as Json[];
      return this.write("Contacts", "ContactID", this.contacts, contact!, init);
    }
    throw new Error(`fake Xero: ${method} ${path}`);
  }

  private async write(
    envelope: string,
    idField: string,
    store: Json[],
    document: Json,
    init: RequestInit
  ): Promise<Response> {
    const key = (init.headers as Record<string, string> | undefined)?.[
      "Idempotency-Key"
    ];
    const replay = key ? this.keys.get(key) : undefined;
    if (replay && this.now - replay.at < XERO_KEY_WINDOW_MS) {
      return json(replay.body);
    }

    let stored: Json;
    const existing = document[idField]
      ? store.find((row) => row[idField] === document[idField])
      : undefined;
    if (existing) {
      Object.assign(existing, document);
      stored = existing;
    } else {
      stored = { ...document, [idField]: `${envelope}-${++this.sequence}` };
      store.push(stored);
    }
    const body = { [envelope]: [stored] };
    if (key) this.keys.set(key, { at: this.now, body });

    const fate = existing ? "deliver" : (this.fates.shift() ?? "deliver");
    if (fate === "lose") return json({ Message: "Gateway Timeout" }, 504);
    if (fate === "hold") {
      const status = await new Promise<number>((resolve) => {
        this.held.push(resolve);
        for (const wake of this.heldWaiters.splice(0)) wake();
      });
      return status === 200 ? json(body) : json({ Message: "Error" }, status);
    }
    return json(body);
  }
}

/**
 * QuickBooks Online at the HTTP boundary: the customers it stores, the
 * `requestid` replay (Intuit answers a repeated requestid with the original
 * create's response) and a fate for the next create's response.
 */
class FakeQuickBooks {
  customers: Json[] = [];
  private replies = new Map<string, Json>();
  private fates: Fate[] = [];
  private sequence = 0;

  /** The fate of the next create; later creates are delivered. */
  next(...fates: Fate[]) {
    this.fates.push(...fates);
  }

  async handle(url: URL, init: RequestInit): Promise<Response> {
    const method = (init.method ?? "GET").toUpperCase();
    const path = url.pathname.replace(/^\/v3\/company\/[^/]+/, "");
    if (method === "GET" && path === "/query") {
      const statement = url.searchParams.get("query") ?? "";
      const match = statement.match(
        /^SELECT \* FROM Customer(?: WHERE DisplayName = '((?:[^'\\]|\\.)*)')? STARTPOSITION/
      );
      if (!match) throw new Error(`fake QuickBooks: query ${statement}`);
      const name = match[1]?.replace(/\\'/g, "'");
      return json({
        QueryResponse: {
          Customer: this.customers.filter(
            (customer) => name === undefined || customer.DisplayName === name
          )
        }
      });
    }
    if (method === "GET" && path === "/preferences") {
      return json({
        Preferences: {
          CurrencyPrefs: {
            HomeCurrency: { value: "USD" },
            MultiCurrencyEnabled: false
          }
        }
      });
    }
    const read = path.match(/^\/customer\/([^/]+)$/);
    if (method === "GET" && read) {
      const customer = this.customers.find((c) => c.Id === read[1]);
      return customer
        ? json({ Customer: customer })
        : json(
            {
              Fault: { Error: [{ Message: "Object Not Found", code: "610" }] }
            },
            400
          );
    }
    if (method === "POST" && path === "/customer") {
      const body = JSON.parse(String(init.body)) as Json;
      if (body.Id) {
        const existing = this.customers.find((c) => c.Id === body.Id);
        if (!existing)
          throw new Error("fake QuickBooks: update of no customer");
        Object.assign(existing, body, {
          SyncToken: String(Number(existing.SyncToken) + 1)
        });
        return json({ Customer: existing });
      }
      const requestId = url.searchParams.get("requestid");
      const replay = requestId ? this.replies.get(requestId) : undefined;
      if (replay) return json(replay);
      const created: Json = {
        ...body,
        Id: String(++this.sequence),
        SyncToken: "0",
        MetaData: {
          CreateTime: "2026-11-02T00:00:00Z",
          LastUpdatedTime: "2026-11-02T00:00:00Z"
        }
      };
      this.customers.push(created);
      const reply = { Customer: { ...created } };
      if (requestId) this.replies.set(requestId, reply);
      if ((this.fates.shift() ?? "deliver") === "lose") {
        return json(
          { Fault: { Error: [{ Message: "Gateway Timeout" }] } },
          504
        );
      }
      return json(reply);
    }
    throw new Error(`fake QuickBooks: ${method} ${path}`);
  }
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" }
  });
}

describe("accounting sync retries (Postgres)", () => {
  // Two connections: a drain whose create is held keeps one while a second
  // drain, or a test moving the clock, runs on the other.
  let db: Db;
  const env = localEnv();
  const client = createClient<Database>(
    `http://localhost:${env.PORT_API}`,
    env.SUPABASE_SERVICE_ROLE_KEY!,
    {
      auth: { autoRefreshToken: false, persistSession: false },
      global: { fetch: ledgerFetch }
    }
  );
  let fake: FakeXero;
  let quickBooks: FakeQuickBooks;

  test.beforeEach(async ({ connect }) => {
    db = await connect({ maxConnections: 2 });
  });

  vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(typeof input === "string" ? input : input.toString());
    if (url.hostname === "api.xero.com") return fake.handle(url, init ?? {});
    // Both QuickBooks hosts: QUICKBOOKS_ENVIRONMENT picks the sandbox one.
    if (
      url.hostname === "quickbooks.api.intuit.com" ||
      url.hostname === "sandbox-quickbooks.api.intuit.com"
    ) {
      return quickBooks.handle(url, init ?? {});
    }
    return realFetch(input, init);
  });
  afterAll(() => vi.unstubAllGlobals());

  /**
   * A Xero-connected company with two mapped balance-sheet accounts and one
   * posted journal between them. `postingSync` is stored as given.
   */
  async function company(postingSync?: Json) {
    fake = new FakeXero();
    const ids = newCompany<"Asset" | "Liability">();
    const { prefix, companyId } = ids;
    const metadata = {
      credentials: {
        type: "oauth2",
        accessToken: "fake-access",
        refreshToken: "fake-refresh",
        providerMetadata: { tenantId: "fake-tenant" }
      },
      ...(postingSync ? { settings: { postingSync } } : {})
    };
    await seedBatch({ db }, async (trx) => {
      await insertCompany(trx, ids, {
        accounts: { Asset: "Asset", Liability: "Liability" }
      });
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      await trx
        .insertInto("externalIntegrationMapping")
        .values(
          (["Asset", "Liability"] as const).map((accountClass, i) => ({
            entityType: "account",
            entityId: `${prefix}-${accountClass}`,
            integration: "xero",
            externalId: `xero-account-${i}`,
            metadata: JSON.stringify({ externalCode: `${i + 1}00` }),
            companyId
          }))
        )
        .execute();
      await trx
        .insertInto("companyIntegration")
        .values({
          id: "xero",
          companyId,
          active: true,
          metadata: JSON.stringify(metadata)
        })
        .execute();
    });
    const provider = getProviderIntegration(
      client,
      companyId,
      ProviderID.XERO,
      metadata as never
    ) as XeroProvider;
    return { companyId, prefix, provider, metadata, integration: "xero" };
  }

  /** A QuickBooks-connected company, with nothing mapped. */
  async function quickBooksCompany() {
    quickBooks = new FakeQuickBooks();
    const ids = newCompany();
    const { prefix, companyId } = ids;
    const metadata = {
      credentials: {
        type: "oauth2",
        accessToken: "fake-access",
        refreshToken: "fake-refresh",
        providerMetadata: { realmId: "fake-realm" }
      }
    };
    await seedBatch({ db }, async (trx) => {
      await insertCompany(trx, ids);
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      await trx
        .insertInto("companyIntegration")
        .values({
          id: "quickbooks",
          companyId,
          active: true,
          metadata: JSON.stringify(metadata)
        })
        .execute();
    });
    const provider = getProviderIntegration(
      client,
      companyId,
      ProviderID.QUICKBOOKS,
      metadata as never
    ) as QboProvider;
    return { companyId, prefix, provider, metadata, integration: "quickbooks" };
  }

  async function postedJournal(
    scope: { companyId: string; prefix: string },
    name: string
  ) {
    const id = `${scope.prefix}-${name}`;
    await db.transaction().execute(async (trx) => {
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      await trx
        .insertInto("journal")
        .values({
          id,
          journalEntryId: `JE-${name}`,
          companyId: scope.companyId,
          postingDate: "2026-11-02",
          status: "Posted",
          sourceType: "Transfer Receipt"
        })
        .execute();
      await trx
        .insertInto("journalLine")
        .values(
          (["Asset", "Liability"] as const).map((accountClass, i) => ({
            journalId: id,
            accountId: `${scope.prefix}-${accountClass}`,
            amount: 100,
            journalLineReference: `${name}-${i}`,
            companyId: scope.companyId
          }))
        )
        .execute();
    });
    return id;
  }

  async function enqueue(
    companyId: string,
    entityType: string,
    entityId: string,
    metadata?: Json,
    integration = "xero"
  ): Promise<SyncOperation> {
    const result = await enqueueSyncOperation(client, {
      companyId,
      integration,
      entityType,
      entityId,
      direction: "push-to-accounting",
      trigger: "posting",
      idempotencyKey: `${entityType}:${entityId}:${crypto.randomUUID()}`,
      createdBy: "system",
      ...(metadata ? { metadata } : {})
    });
    if (!result.data) throw new Error(result.error ?? "enqueue skipped");
    return result.data;
  }

  async function operation(companyId: string, id: string) {
    const { data } = await getSyncOperationsByIds(client, {
      companyId,
      ids: [id]
    });
    return data[0]!;
  }

  /**
   * The attempt was abandoned this long ago: what a stale reclaim sees.
   * Operations in `fresh` keep their attempt time.
   */
  async function age(companyId: string, minutes: number, fresh: string[] = []) {
    let update = db
      .updateTable("accountingSyncOperation")
      .set({
        lastAttemptAt: sql`"lastAttemptAt" - make_interval(mins => ${minutes})`
      })
      .where("companyId", "=", companyId)
      .where("status", "=", "In Flight");
    if (fresh.length > 0) update = update.where("id", "not in", fresh);
    await update.execute();
    fake.now += minutes * MINUTE;
  }

  function drain(scope: {
    companyId: string;
    provider: XeroProvider | QboProvider;
    metadata: unknown;
    integration: string;
  }) {
    return drainSyncOperations({
      client,
      database: db,
      companyId: scope.companyId,
      integration: scope.integration,
      provider: scope.provider,
      integrationMetadata: scope.metadata,
      topology: buildIntegrationTopology([], [])
    });
  }

  test("a journal whose create response was lost is created once when its operation is retried", async () => {
    const scope = await company();
    const journalId = await postedJournal(scope, "lost");
    const op = await enqueue(scope.companyId, "journalEntry", journalId);

    fake.next("lose");
    await drain(scope);
    expect((await operation(scope.companyId, op.id)).status).toBe("Failed");

    fake.now += 10 * MINUTE;
    await transitionOperation(client, {
      id: op.id,
      companyId: scope.companyId,
      to: "Pending",
      userId: "system"
    });
    await drain(scope);

    expect(fake.journals.map((j) => j.ManualJournalID)).toEqual([
      "ManualJournals-1"
    ]);
    expect(await operation(scope.companyId, op.id)).toMatchObject({
      status: "Completed",
      externalId: "ManualJournals-1"
    });
  });

  // A rate limit is not the operations' failure: what was pushed before it
  // closes, and the rest of the claim goes back to Pending for the retry
  // after Retry-After, with the claim kept off the attempt cap.
  test("a rate limit closes what was pushed and hands the rest of the claim back", async () => {
    const scope = await company();
    const pushed = await enqueue(
      scope.companyId,
      "journalEntry",
      await postedJournal(scope, "before-limit")
    );
    const limited = await enqueue(
      scope.companyId,
      "journalEntry",
      await postedJournal(scope, "limited")
    );
    const customerId = `${scope.prefix}-customer`;
    await db
      .insertInto("customer")
      .values({ id: customerId, name: "Later", companyId: scope.companyId })
      .execute();
    const later = await enqueue(scope.companyId, "customer", customerId);

    fake.writesBeforeLimit = 1;
    await expect(drain(scope)).rejects.toThrow(/retrying after 60s/);

    expect(await operation(scope.companyId, pushed.id)).toMatchObject({
      status: "Completed",
      externalId: "ManualJournals-1"
    });
    for (const id of [limited.id, later.id]) {
      expect(await operation(scope.companyId, id)).toMatchObject({
        status: "Pending",
        attemptCount: 1,
        metadata: { rateLimitedClaims: 1 }
      });
    }

    fake.writesBeforeLimit = Number.POSITIVE_INFINITY;
    await drain(scope);
    for (const id of [limited.id, later.id]) {
      expect((await operation(scope.companyId, id)).status).toBe("Completed");
    }
    expect(fake.journals).toHaveLength(2);
  });

  // Every edit and every sweep enqueues a record that has not synced, so one
  // it refuses for the same reason each time would fill the activity list.
  test("a record refused again for the same reason keeps one row, and a different outcome keeps its own", async () => {
    const scope = await quickBooksCompany();
    const customerId = `${scope.prefix}-long-name`;
    await db
      .insertInto("customer")
      .values({
        id: customerId,
        name: "Long name ".repeat(11),
        companyId: scope.companyId
      })
      .execute();
    const rename = (name: string) =>
      db
        .updateTable("customer")
        .set({ name })
        .where("id", "=", customerId)
        .where("companyId", "=", scope.companyId)
        .execute();
    const push = async () => {
      await enqueue(
        scope.companyId,
        "customer",
        customerId,
        undefined,
        scope.integration
      );
      await drain(scope);
    };
    const rows = () =>
      db
        .selectFrom("accountingSyncOperation")
        .select(["id", "status", "attemptCount", "errorMessage"])
        .where("companyId", "=", scope.companyId)
        .orderBy("createdAt")
        .execute();

    await push();
    const [first] = await rows();
    await push();
    await push();
    const repeated = await rows();
    expect(repeated).toEqual([
      expect.objectContaining({ status: "Warning", attemptCount: 1 })
    ]);
    expect(repeated[0]!.id).not.toBe(first!.id);

    await rename("Long name ".repeat(12));
    await push();
    await rename("Short name");
    await push();
    await rename("Long name ".repeat(11));
    await push();

    expect((await rows()).map((row) => [row.status, row.errorMessage])).toEqual(
      [
        ["Warning", expect.stringContaining("is 110 characters")],
        ["Warning", expect.stringContaining("is 120 characters")],
        ["Completed", null],
        ["Warning", expect.stringContaining("is 110 characters")]
      ]
    );
  });

  test("a row a person skipped stays when the record is refused again", async () => {
    const scope = await quickBooksCompany();
    const customerId = `${scope.prefix}-skipped`;
    await db
      .insertInto("customer")
      .values({
        id: customerId,
        name: "Long name ".repeat(11),
        companyId: scope.companyId
      })
      .execute();
    const push = async () => {
      const op = await enqueue(
        scope.companyId,
        "customer",
        customerId,
        undefined,
        scope.integration
      );
      await drain(scope);
      return op;
    };
    const skipped = await push();
    await transitionOperation(client, {
      id: skipped.id,
      companyId: scope.companyId,
      to: "Skipped",
      userId: "system"
    });

    const again = await push();

    expect((await operation(scope.companyId, skipped.id)).status).toBe(
      "Skipped"
    );
    expect((await operation(scope.companyId, again.id)).status).toBe("Warning");
  });

  test("a journal's first push makes one call to Xero", async () => {
    const scope = await company();
    const journalId = await postedJournal(scope, "first");
    await enqueue(scope.companyId, "journalEntry", journalId);

    await drain(scope);

    // The organisation read is the lock date, which every push reads.
    expect(fake.requests.filter((r) => r !== "GET /Organisation")).toEqual([
      "POST /ManualJournals"
    ]);
  });

  // The reconciler enqueues a new row for an entity whose push failed: that
  // row's first attempt still looks for what the failed one created.
  test("a journal whose lost create is pushed again under a new operation is created once", async () => {
    const scope = await company();
    const journalId = await postedJournal(scope, "requeued");
    const lost = await enqueue(scope.companyId, "journalEntry", journalId);

    fake.next("lose");
    await drain(scope);
    expect((await operation(scope.companyId, lost.id)).status).toBe("Failed");

    fake.now += 10 * MINUTE;
    const again = await enqueue(scope.companyId, "journalEntry", journalId);
    await drain(scope);

    expect(fake.journals.map((j) => j.ManualJournalID)).toEqual([
      "ManualJournals-1"
    ]);
    expect(await operation(scope.companyId, again.id)).toMatchObject({
      status: "Completed",
      attemptCount: 1,
      externalId: "ManualJournals-1"
    });
  });

  /**
   * Attempt 1's create reaches Xero and its response is held; the row goes
   * stale, attempt 2 reclaims and finishes it; then attempt 1's response
   * arrives as a 500.
   */
  async function staleReclaim(name: string) {
    const scope = await company();
    const journalId = await postedJournal(scope, name);
    const op = await enqueue(scope.companyId, "journalEntry", journalId);

    fake.next("hold");
    const first = drain(scope);
    await fake.heldCreate();

    await age(scope.companyId, 11);
    await drain(scope);
    fake.release(500);
    await first;
    return operation(scope.companyId, op.id);
  }

  test("a stale reclaim of a journal still being pushed creates it once", async () => {
    await staleReclaim("stale-create");
    expect(fake.journals.map((j) => j.ManualJournalID)).toEqual([
      "ManualJournals-1"
    ]);
  });

  test("a reclaimed attempt's late failure does not reopen the operation the newer attempt completed", async () => {
    expect(await staleReclaim("stale-close")).toMatchObject({
      status: "Completed",
      attemptCount: 2
    });
  });

  test("an edit made while a customer's push is in flight is pushed afterwards", async () => {
    const scope = await company();
    const customerId = `${scope.prefix}-customer`;
    await db
      .insertInto("customer")
      .values({
        id: customerId,
        name: "Before",
        companyId: scope.companyId,
        updatedAt: sql<string>`now() - interval '1 hour'`
      })
      .execute();
    await enqueue(scope.companyId, "customer", customerId);

    fake.next("hold");
    const push = drain(scope);
    await fake.heldCreate();
    await db
      .updateTable("customer")
      .set({ name: "After", updatedAt: sql<string>`now()` })
      .where("id", "=", customerId)
      .execute();
    fake.release(200);
    await push;

    const reconciled = await reconcileEntities({
      client,
      database: db,
      companyId: scope.companyId,
      providerId: "xero",
      integrationMetadata: scope.metadata,
      topology: buildIntegrationTopology([], []),
      createdBy: "system",
      scope: crypto.randomUUID(),
      refs: [{ entityType: "customer", entityId: customerId }]
    });
    expect(reconciled.enqueued).toBe(1);

    await drain(scope);
    expect(fake.contacts.map((c) => c.Name)).toEqual(["After"]);
  });

  // QuickBooks answers a repeated requestid with the first create's
  // response. The retry sends the same key, so it gets the customer the lost
  // create made, and then writes the rename over it: no second customer.
  test("a QuickBooks customer renamed after a create whose response was lost is pushed with its new name", async () => {
    const scope = await quickBooksCompany();
    const customerId = `${scope.prefix}-customer`;
    await db
      .insertInto("customer")
      .values({
        id: customerId,
        name: "Before",
        companyId: scope.companyId,
        updatedAt: sql<string>`now() - interval '1 hour'`
      })
      .execute();
    const op = await enqueue(
      scope.companyId,
      "customer",
      customerId,
      undefined,
      "quickbooks"
    );

    quickBooks.next("lose");
    await drain(scope);
    expect((await operation(scope.companyId, op.id)).status).toBe("Failed");
    // The create reached QuickBooks; only its response was lost.
    expect(quickBooks.customers.map((c) => c.DisplayName)).toEqual(["Before"]);

    await db
      .updateTable("customer")
      .set({ name: "After", updatedAt: sql<string>`now()` })
      .where("id", "=", customerId)
      .execute();
    await transitionOperation(client, {
      id: op.id,
      companyId: scope.companyId,
      to: "Pending",
      userId: "system"
    });
    await drain(scope);
    // Whatever the retry linked, a reconcile pushes an edit it did not.
    await reconcileEntities({
      client,
      database: db,
      companyId: scope.companyId,
      providerId: "quickbooks",
      integrationMetadata: scope.metadata,
      topology: buildIntegrationTopology([], []),
      createdBy: "system",
      scope: crypto.randomUUID(),
      refs: [{ entityType: "customer", entityId: customerId }]
    });
    await drain(scope);

    const mapping = await db
      .selectFrom("externalIntegrationMapping")
      .select("externalId")
      .where("companyId", "=", scope.companyId)
      .where("integration", "=", "quickbooks")
      .where("entityType", "=", "customer")
      .where("entityId", "=", customerId)
      .executeTakeFirstOrThrow();
    // One customer, the one the first create made, now carrying the rename.
    expect(quickBooks.customers.map((c) => [c.Id, c.DisplayName])).toEqual([
      ["1", "After"]
    ]);
    expect(mapping.externalId).toBe("1");
  });

  // Intuit answers a repeated requestid with the record it made even after
  // that record was deleted, and a replacement can be deleted in its turn.
  test("a QuickBooks customer deleted there is created again once a person asks, and once per request", async () => {
    const scope = await quickBooksCompany();
    const customerId = `${scope.prefix}-deleted`;
    await db
      .insertInto("customer")
      .values({ id: customerId, name: "Acme", companyId: scope.companyId })
      .execute();
    const push = async () => {
      await db
        .updateTable("customer")
        .set({ updatedAt: sql<string>`now()` })
        .where("id", "=", customerId)
        .where("companyId", "=", scope.companyId)
        .execute();
      const op = await enqueue(
        scope.companyId,
        "customer",
        customerId,
        undefined,
        "quickbooks"
      );
      await drain(scope);
      return op.id;
    };
    const recreate = (operationId: string) =>
      recreateDeletedRemote(db, {
        companyId: scope.companyId,
        integration: "quickbooks",
        operationId,
        userId: "system",
        isDeleted: (entityType, externalId) =>
          scope.provider.isDeleted(entityType, externalId)
      });
    const linkedTo = async () =>
      (
        await db
          .selectFrom("externalIntegrationMapping")
          .select("externalId")
          .where("companyId", "=", scope.companyId)
          .where("entityType", "=", "customer")
          .where("entityId", "=", customerId)
          .executeTakeFirst()
      )?.externalId;

    await push();
    quickBooks.customers = [];
    const failed = await push();
    expect(await operation(scope.companyId, failed)).toMatchObject({
      status: "Failed",
      errorCode: "REMOTE_NOT_FOUND"
    });
    expect(quickBooks.customers).toEqual([]);

    const clicks = await Promise.all([recreate(failed), recreate(failed)]);
    expect(clicks.sort()).toEqual(["not-waiting", "queued"]);
    expect(await linkedTo()).toBeUndefined();

    quickBooks.next("lose");
    await drain(scope);
    expect((await operation(scope.companyId, failed)).status).toBe("Failed");
    await transitionOperation(client, {
      id: failed,
      companyId: scope.companyId,
      to: "Pending",
      userId: "system"
    });
    await drain(scope);
    expect(quickBooks.customers.map((c) => c.Id)).toEqual(["2"]);
    expect(await linkedTo()).toBe("2");
    expect(await recreate(failed)).toBe("not-waiting");

    quickBooks.customers = [];
    const failedAgain = await push();
    expect(await recreate(failedAgain)).toBe("queued");
    await drain(scope);
    expect(quickBooks.customers.map((c) => c.Id)).toEqual(["3"]);
    expect(await linkedTo()).toBe("3");
  });

  /** A company that consolidates Transfer Receipts daily, with one posted journal per name queued. */
  function dailyCompany(...names: string[]) {
    return dailyCompanyWith({}, names);
  }

  async function dailyCompanyWith(postingSync: Json, names: string[]) {
    const scope = await company({
      ...postingSync,
      sourceTypes: {
        "Transfer Receipt": { enabled: true, granularity: "daily-summary" }
      }
    });
    const ops: SyncOperation[] = [];
    for (const name of names) ops.push(await queueMember(scope, name));
    // A fresh provider per run, as each cron run builds its own.
    const consolidate = () =>
      consolidateIntegration({
        client,
        database: db,
        companyId: scope.companyId,
        providerId: ProviderID.XERO,
        integrationMetadata: scope.metadata,
        provider: getProviderIntegration(
          client,
          scope.companyId,
          ProviderID.XERO,
          scope.metadata as never
        ) as XeroProvider,
        createdBy: "system"
      });
    return { scope, ops, consolidate };
  }

  async function queueMember(
    scope: { companyId: string; prefix: string },
    name: string
  ) {
    return enqueue(
      scope.companyId,
      "journalEntry",
      await postedJournal(scope, name),
      { granularity: "daily-summary" }
    );
  }

  async function marker(companyId: string) {
    return db
      .selectFrom("accountingSyncOperation")
      .select(["status", "externalId", "metadata"])
      .where("companyId", "=", companyId)
      .where("entityId", "like", "daily:%")
      .executeTakeFirstOrThrow();
  }

  test("a consolidation that died after creating the day's summary journal does not create a second one", async () => {
    const { scope, ops, consolidate } = await dailyCompany("day-1", "day-2");

    fake.next("hold");
    const died = consolidate();
    await fake.heldCreate();

    await age(scope.companyId, 24 * 60);
    await consolidate();
    fake.release(500);
    await died;

    expect(fake.journals.map((j) => j.ManualJournalID)).toEqual([
      "ManualJournals-1"
    ]);
    for (const op of ops) {
      expect(await operation(scope.companyId, op.id)).toMatchObject({
        status: "Completed",
        externalId: "ManualJournals-1"
      });
    }
  });
  // The members of a summary already in Xero are booked by it, even when a
  // later run would refuse to push them now (here: an account was unmapped).
  test("a died run's members are completed against its summary even when they would now be ejected", async () => {
    const { scope, ops, consolidate } = await dailyCompany(
      "eject-1",
      "eject-2"
    );

    fake.next("hold");
    const died = consolidate();
    await fake.heldCreate();
    await db
      .deleteFrom("externalIntegrationMapping")
      .where("companyId", "=", scope.companyId)
      .where("entityType", "=", "account")
      .where("entityId", "=", `${scope.prefix}-Liability`)
      .execute();

    await age(scope.companyId, 24 * 60);
    await consolidate();
    fake.release(500);
    await died;

    expect(fake.journals.map((j) => j.ManualJournalID)).toEqual([
      "ManualJournals-1"
    ]);
    for (const op of ops) {
      expect(await operation(scope.companyId, op.id)).toMatchObject({
        status: "Completed",
        externalId: "ManualJournals-1"
      });
    }
  });

  // A member the recovering run did not claim is still in the summary: it
  // must never go out again as a journal of its own. The first run's process
  // dies during the create, so its response never arrives.
  test("a member of a recovered summary that the recovering run did not claim is never pushed on its own", async () => {
    const {
      scope,
      ops: [first, second],
      consolidate
    } = await dailyCompany("unclaimed-1", "unclaimed-2");

    fake.next("hold");
    void consolidate();
    await fake.heldCreate();

    await age(scope.companyId, 24 * 60, [second!.id]);
    await consolidate();
    expect(await operation(scope.companyId, first!.id)).toMatchObject({
      status: "Completed",
      externalId: "ManualJournals-1"
    });

    await age(scope.companyId, 24 * 60);
    await consolidate();

    expect(fake.journals.map((j) => j.ManualJournalID)).toEqual([
      "ManualJournals-1"
    ]);
    expect(await operation(scope.companyId, second!.id)).toMatchObject({
      status: "Completed",
      externalId: "ManualJournals-1"
    });
  });

  test("a recovering run that claims only the day's marker closes it as the summary its members are in", async () => {
    const { scope, ops, consolidate } = await dailyCompany(
      "stray-1",
      "stray-2"
    );

    fake.next("hold");
    void consolidate();
    await fake.heldCreate();

    await age(
      scope.companyId,
      24 * 60,
      ops.map((op) => op.id)
    );
    await consolidate();
    await age(scope.companyId, 24 * 60);
    await consolidate();

    expect(fake.journals.map((j) => j.ManualJournalID)).toEqual([
      "ManualJournals-1"
    ]);
    for (const op of ops) {
      expect(await operation(scope.companyId, op.id)).toMatchObject({
        status: "Completed",
        externalId: "ManualJournals-1"
      });
    }
  });

  /** A day whose summary create lost its response; a person then skips its marker and retries its members. */
  async function skippedDay(name: string) {
    const day = await dailyCompany(`${name}-1`, `${name}-2`);
    fake.next("lose");
    await day.consolidate();
    const { id } = await db
      .selectFrom("accountingSyncOperation")
      .select("id")
      .where("companyId", "=", day.scope.companyId)
      .where("entityId", "like", "daily:%")
      .executeTakeFirstOrThrow();
    fake.now += 10 * MINUTE;
    for (const operationId of [id, ...day.ops.map((op) => op.id)]) {
      await transitionOperation(client, {
        id: operationId,
        companyId: day.scope.companyId,
        to: operationId === id ? "Skipped" : "Pending",
        userId: "system"
      });
    }
    return day;
  }

  // A person's Skip settles the day: it is never pushed again as a summary.
  // Its retried members go out on their own, unless the summary booked them.
  test("the members of a skipped day whose summary is in Xero are completed against it", async () => {
    const { scope, ops, consolidate } = await skippedDay("skip-booked");

    await consolidate();

    expect(fake.journals.map((j) => j.ManualJournalID)).toEqual([
      "ManualJournals-1"
    ]);
    for (const op of ops) {
      expect(await operation(scope.companyId, op.id)).toMatchObject({
        status: "Completed",
        externalId: "ManualJournals-1"
      });
    }
    expect((await marker(scope.companyId)).status).toBe("Skipped");
  });

  test("the members of a skipped day with no summary in Xero are pushed on their own", async () => {
    const { scope, ops, consolidate } = await skippedDay("skip-empty");
    // The person removed the lost summary in Xero before skipping the day.
    fake.journals.length = 0;

    await consolidate();

    expect(fake.journals).toHaveLength(2);
    for (const op of ops) {
      expect((await operation(scope.companyId, op.id)).status).toBe(
        "Completed"
      );
    }
    expect((await marker(scope.companyId)).status).toBe("Skipped");
  });

  // Retry on a skipped marker sends the day again: the summary its members
  // were completed against is the day's, so no second journal is made.
  test("a skipped day's marker that is retried closes as the summary in Xero", async () => {
    const { scope, consolidate } = await skippedDay("skip-retried");
    await consolidate();
    const { id } = await db
      .selectFrom("accountingSyncOperation")
      .select("id")
      .where("companyId", "=", scope.companyId)
      .where("entityId", "like", "daily:%")
      .executeTakeFirstOrThrow();
    fake.now += 10 * MINUTE;
    await transitionOperation(client, {
      id,
      companyId: scope.companyId,
      to: "Pending",
      userId: "system"
    });

    await consolidate();

    expect(fake.journals.map((j) => j.ManualJournalID)).toEqual([
      "ManualJournals-1"
    ]);
    expect(await marker(scope.companyId)).toMatchObject({
      status: "Completed",
      externalId: "ManualJournals-1"
    });
  });

  // The first run recorded its push and is still sending it. A run that
  // claims only the marker must not close the day as empty: the summary may
  // land after it, and the members would then push again on their own.
  test("a stray marker whose recorded summary is not in Xero yet waits for it", async () => {
    const { scope, ops, consolidate } = await dailyCompany("late-1", "late-2");

    fake.next("hold");
    void consolidate();
    await fake.heldCreate();
    const sending = fake.journals.splice(0);

    await age(
      scope.companyId,
      24 * 60,
      ops.map((op) => op.id)
    );
    await consolidate();
    expect((await marker(scope.companyId)).status).toBe("Failed");

    fake.journals.push(...sending);
    await age(scope.companyId, 24 * 60);
    await consolidate();

    expect(fake.journals.map((j) => j.ManualJournalID)).toEqual([
      "ManualJournals-1"
    ]);
    for (const op of ops) {
      expect(await operation(scope.companyId, op.id)).toMatchObject({
        status: "Completed",
        externalId: "ManualJournals-1"
      });
    }
  });

  /** A consolidated day, then a person re-sends one of its journals from Sync Activity. */
  async function resentMember(name: string, summaryDeletedInXero: boolean) {
    const day = await dailyCompany(`${name}-1`, `${name}-2`);
    await day.consolidate();
    if (summaryDeletedInXero) fake.journals[0]!.Status = "DELETED";
    await transitionOperation(client, {
      id: day.ops[0]!.id,
      companyId: day.scope.companyId,
      to: "Pending",
      userId: "system"
    });
    await day.consolidate();
    return operation(day.scope.companyId, day.ops[0]!.id);
  }

  test("a re-sent journal of a day whose summary is in Xero is not pushed again", async () => {
    expect(await resentMember("resend-live", false)).toMatchObject({
      status: "Completed",
      externalId: "ManualJournals-1"
    });
    expect(fake.journals.map((j) => j.ManualJournalID)).toEqual([
      "ManualJournals-1"
    ]);
  });

  // The summary was deleted in Xero, so it books nothing: the re-sent
  // journal goes out on its own rather than completing against it.
  test("a re-sent journal of a day whose summary was deleted in Xero is pushed on its own", async () => {
    expect(await resentMember("resend-deleted", true)).toMatchObject({
      status: "Completed",
      externalId: "ManualJournals-2"
    });
    expect(fake.journals.map((j) => j.ManualJournalID)).toEqual([
      "ManualJournals-1",
      "ManualJournals-2"
    ]);
  });

  // Two runs at once: the second claims a member that arrived after the
  // first claimed the day's marker. Only the marker's holder pushes the day.
  test("a run that did not claim the day's marker leaves the day to the run that holds it", async () => {
    const { scope, ops, consolidate } = await dailyCompany("held-1", "held-2");

    fake.next("hold");
    const first = consolidate();
    await fake.heldCreate();
    const arrived = await queueMember(scope, "held-3");

    await consolidate();
    expect(fake.journals).toHaveLength(1);

    fake.release(200);
    await first;
    expect(await marker(scope.companyId)).toMatchObject({
      status: "Completed",
      externalId: "ManualJournals-1",
      metadata: expect.objectContaining({
        journalIds: ops.map((op) => op.entityId)
      })
    });
    expect((await operation(scope.companyId, arrived.id)).status).toBe(
      "In Flight"
    );
  });

  test("a day whose push could not be recorded fails its members instead of leaving them In Flight", async () => {
    const { scope, ops, consolidate } = await dailyCompany("unrecorded-1");

    failLedgerRequest = (url, init) =>
      url.includes("/accountingSyncOperation") &&
      init.method === "PATCH" &&
      String(init.body).includes('"push"');
    try {
      await consolidate();
    } finally {
      failLedgerRequest = null;
    }

    expect(fake.journals).toEqual([]);
    expect((await operation(scope.companyId, ops[0]!.id)).status).toBe(
      "Failed"
    );
  });

  // A failed day keeps its marker; retried members are consolidated under it.
  test("members retried after the day's push failed are consolidated once", async () => {
    const { scope, ops, consolidate } = await dailyCompany(
      "retry-1",
      "retry-2"
    );

    fake.next("lose");
    await consolidate();
    expect((await marker(scope.companyId)).status).toBe("Failed");

    fake.now += 10 * MINUTE;
    for (const op of ops) {
      await transitionOperation(client, {
        id: op.id,
        companyId: scope.companyId,
        to: "Pending",
        userId: "system"
      });
    }
    await consolidate();

    expect(fake.journals.map((j) => j.ManualJournalID)).toEqual([
      "ManualJournals-1"
    ]);
    for (const op of ops) {
      expect(await operation(scope.companyId, op.id)).toMatchObject({
        status: "Completed",
        externalId: "ManualJournals-1"
      });
    }
  });

  // A summary past the books' lock date moves to the day after it, but never
  // past the company's today: dated in the future, it would sit outside every
  // report up to today. The company's zone is one whose date is not UTC's
  // right now, so the UTC day in its place would show.
  describe("a daily summary re-dated past the lock date", () => {
    const zone =
      datetime.now("UTC").hour < 12 ? "Etc/GMT+12" : "Pacific/Kiritimati";

    async function lockedDay(
      name: string,
      lockDate: (today: string) => string
    ) {
      const today = datetime.today(zone);
      const day = await dailyCompanyWith(
        {
          periodLockPolicy: "redate",
          lockDate: lockDate(today.toString())
        },
        [`${name}-1`, `${name}-2`]
      );
      await db
        .updateTable("company")
        .set({ timezone: zone })
        .where("id", "=", day.scope.companyId)
        .execute();
      await day.consolidate();
      return { ...day, today: today.toString() };
    }

    test("parks its journals when the day after the lock date is after today", async () => {
      const { scope, ops } = await lockedDay("lock-today", (today) => today);

      expect(fake.journals).toEqual([]);
      for (const op of ops) {
        expect(await operation(scope.companyId, op.id)).toMatchObject({
          status: "Warning",
          errorCode: "PERIOD_LOCKED"
        });
      }
    });

    test("is dated today when the lock date is yesterday", async () => {
      const { ops, scope, today } = await lockedDay("lock-yesterday", () =>
        datetime.today(zone).subtract({ days: 1 }).toString()
      );

      expect(fake.journals.map((j) => j.Date)).toEqual([today]);
      for (const op of ops) {
        expect((await operation(scope.companyId, op.id)).status).toBe(
          "Completed"
        );
      }
    });
  });
});

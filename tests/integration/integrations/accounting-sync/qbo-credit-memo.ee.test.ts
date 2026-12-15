// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// A customer credit memo pushed to QuickBooks Online over the real syncer,
// mappings and memo rows. QuickBooks' HTTP API is the one faked boundary: it
// stores what it is sent and answers a repeated `requestid` with the first
// create's response, as Intuit does. The payloads are tested by value in
// packages/ee/src/accounting/providers/quickbooks-online/entities/__tests__/credit-memo.test.ts.

import {
  getProviderIntegration,
  ProviderID,
  QBO_MEMO_APPLICATION_ENTITY_TYPE,
  QboCreditMemoSyncer,
  type QboProvider,
  upsertAccountMappings
} from "@carbon/ee/accounting";
import { type Company, seedBatch, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { afterAll, beforeEach, vi } from "vitest";

type Json = Record<string, any>;

const quickBooks = {
  items: [] as Json[],
  creditMemos: [] as Json[],
  payments: [] as Json[],
  replies: new Map<string, Json>(),
  /** Refuse the application made after this many have been made, once. */
  refuseApplicationAfter: null as number | null,
  reset() {
    this.items = [];
    this.creditMemos = [];
    this.payments = [];
    this.replies.clear();
    this.refuseApplicationAfter = null;
  },
  handle(url: URL, init: RequestInit): Response {
    const method = (init.method ?? "GET").toUpperCase();
    const path = url.pathname.replace(/^\/v3\/company\/[^/]+/, "");
    const read = path.match(/^\/creditmemo\/([^/]+)$/);
    if (method === "GET" && read) {
      const found = this.creditMemos.find((memo) => memo.Id === read[1]);
      return found
        ? Response.json({ CreditMemo: found })
        : Response.json(
            { Fault: { Error: [{ Message: "Object Not Found" }] } },
            { status: 400 }
          );
    }
    if (method !== "POST")
      throw new Error(`fake QuickBooks: ${method} ${path}`);

    const body = JSON.parse(String(init.body)) as Json;
    const requestId = url.searchParams.get("requestid");
    const replay = requestId ? this.replies.get(requestId) : undefined;
    if (replay) return Response.json(replay);

    let reply: Json;
    if (path === "/item") {
      const item = { ...body, Id: `item-${this.items.length + 1}` };
      this.items.push(item);
      reply = { Item: item };
    } else if (path === "/creditmemo") {
      const memo = {
        ...body,
        Id: `cm-${this.creditMemos.length + 1}`,
        SyncToken: "0",
        MetaData: { LastUpdatedTime: "2026-09-21T10:00:00Z" }
      };
      this.creditMemos.push(memo);
      reply = { CreditMemo: memo };
    } else if (path === "/payment") {
      if (this.payments.length === this.refuseApplicationAfter) {
        this.refuseApplicationAfter = null;
        return Response.json(
          { Fault: { Error: [{ Message: "Service unavailable" }] } },
          { status: 500 }
        );
      }
      const payment = { ...body, Id: `pay-${this.payments.length + 1}` };
      this.payments.push(payment);
      reply = { Payment: payment };
    } else {
      throw new Error(`fake QuickBooks: ${method} ${path}`);
    }
    if (requestId) this.replies.set(requestId, reply);
    return Response.json(reply);
  }
};

const realFetch = globalThis.fetch;
vi.stubGlobal(
  "fetch",
  async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    // Both QuickBooks hosts: QUICKBOOKS_ENVIRONMENT picks the sandbox one.
    return url.hostname === "quickbooks.api.intuit.com" ||
      url.hostname === "sandbox-quickbooks.api.intuit.com"
      ? quickBooks.handle(url, init)
      : realFetch(input, init);
  }
);
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => quickBooks.reset());

const metadata = {
  credentials: {
    type: "oauth2",
    accessToken: "fake-access",
    refreshToken: "fake-refresh",
    providerMetadata: { realmId: "fake-realm" }
  }
};

/** A QuickBooks-connected company whose customer and sales account are
 *  mapped: the sales account is the reason account its memos credit. */
async function connect(company: Company) {
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("companyIntegration")
      .values({
        id: "quickbooks",
        companyId: company.companyId,
        active: true,
        metadata: JSON.stringify(metadata)
      })
      .execute();
    await trx
      .insertInto("externalIntegrationMapping")
      .values({
        entityType: "customer",
        entityId: company.customerId,
        integration: "quickbooks",
        externalId: "17",
        companyId: company.companyId
      })
      .execute();
  });
  await upsertAccountMappings(company.db, {
    companyId: company.companyId,
    integration: "quickbooks",
    userId: USER,
    mappings: [
      {
        accountId: company.account("sales"),
        externalId: "84",
        externalCode: "4100",
        externalName: "Sales Returns"
      }
    ]
  });
}

/** A new syncer per push, as each drain builds its own. */
function syncer(
  company: Company,
  client: Parameters<typeof getProviderIntegration>[0]
) {
  return new QboCreditMemoSyncer({
    database: company.db,
    companyId: company.companyId,
    provider: getProviderIntegration(
      client,
      company.companyId,
      ProviderID.QUICKBOOKS,
      metadata as never
    ) as QboProvider,
    config: { enabled: true, direction: "push-to-accounting", owner: "carbon" },
    entityType: "creditMemo"
  });
}

/** A Posted customer credit memo of 250 against the sales account, applied
 *  100 to each of `invoices` (Carbon sales invoice id → QuickBooks id). */
async function postedMemo(
  company: Company,
  name: string,
  invoices: Record<string, string> = {}
) {
  const memoId = `${company.prefix}-${name}`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("memo")
      .values({
        id: memoId,
        memoId: name,
        customerId: company.customerId,
        direction: "Credit",
        status: "Posted",
        memoDate: "2026-09-20",
        postingDate: "2026-09-21",
        currencyCode: "USD",
        exchangeRate: 1,
        amount: 250,
        reasonAccount: company.account("sales"),
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    for (const [invoiceId, remoteId] of Object.entries(invoices)) {
      await trx
        .insertInto("salesInvoice")
        .values({
          id: invoiceId,
          invoiceId,
          customerId: company.customerId,
          currencyCode: "USD",
          exchangeRate: 1,
          status: "Submitted",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("invoiceSettlement")
        .values({
          id: `${invoiceId}-settlement`,
          memoId,
          targetSalesInvoiceId: invoiceId,
          sourceAmount: 100,
          appliedAmount: 100,
          sourceExchangeRate: 1,
          targetExchangeRate: 1,
          appliedDate: "2026-09-22",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("externalIntegrationMapping")
        .values({
          entityType: "invoice",
          entityId: invoiceId,
          integration: "quickbooks",
          externalId: remoteId,
          companyId: company.companyId
        })
        .execute();
    }
  });
  return memoId;
}

const applications = (company: Company) =>
  company.db
    .selectFrom("externalIntegrationMapping")
    .select(["entityId", "externalId"])
    .where("companyId", "=", company.companyId)
    .where("integration", "=", "quickbooks")
    .where("entityType", "=", QBO_MEMO_APPLICATION_ENTITY_TYPE)
    .orderBy("entityId")
    .execute();

test("the memos of one reason account share one QuickBooks Service item", async ({
  client,
  company
}) => {
  await connect(company);
  const first = await postedMemo(company, "CM-1");
  const second = await postedMemo(company, "CM-2");

  await expect(
    syncer(company, client).pushToAccounting(first)
  ).resolves.toMatchObject({ status: "success" });
  await expect(
    syncer(company, client).pushToAccounting(second)
  ).resolves.toMatchObject({ status: "success" });

  expect(quickBooks.items).toEqual([
    expect.objectContaining({
      Type: "Service",
      IncomeAccountRef: expect.objectContaining({ value: "84" }),
      Name: expect.stringMatching(/ \(Carbon\)$/)
    })
  ]);
  expect(
    quickBooks.creditMemos.map(
      (memo) => memo.Line[0].SalesItemLineDetail.ItemRef.value
    )
  ).toEqual(["item-1", "item-1"]);
});

test("a memo whose second application fails keeps the first, and its retry applies only the second", async ({
  client,
  company
}) => {
  await connect(company);
  const invoiceOne = `${company.prefix}-invoice-1`;
  const invoiceTwo = `${company.prefix}-invoice-2`;
  const memoId = await postedMemo(company, "CM-1", {
    [invoiceOne]: "qbo-invoice-1",
    [invoiceTwo]: "qbo-invoice-2"
  });
  quickBooks.refuseApplicationAfter = 1;

  await expect(
    syncer(company, client).pushToAccounting(memoId)
  ).resolves.toMatchObject({ status: "error" });
  const [kept] = await applications(company);
  expect(await applications(company)).toEqual([
    { entityId: expect.any(String), externalId: "pay-1" }
  ]);

  await expect(
    syncer(company, client).pushToAccounting(memoId)
  ).resolves.toMatchObject({ status: "success", remoteId: "cm-1" });

  // Applying the first settlement twice would credit its invoice twice.
  expect(
    quickBooks.payments
      .map((payment) => payment.Line[0].LinkedTxn[0].TxnId)
      .sort()
  ).toEqual(["qbo-invoice-1", "qbo-invoice-2"]);
  expect(quickBooks.creditMemos).toHaveLength(1);
  const settled = await applications(company);
  expect(settled.map((row) => row.entityId).sort()).toEqual([
    `${memoId}:${invoiceOne}-settlement`,
    `${memoId}:${invoiceTwo}-settlement`
  ]);
  expect(settled).toContainEqual(kept);
});

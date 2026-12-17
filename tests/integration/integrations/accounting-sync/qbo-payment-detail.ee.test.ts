// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// The payment detail setting: a receipt over several invoices is one
// QuickBooks payment, and a pulled payment keeps the account and number
// QuickBooks holds. Without the setting both stay as they were.

import { registerPostings } from "@carbon/api/postings.server";
import {
  ProviderID,
  SyncFactory,
  upsertAccountMappings
} from "@carbon/ee/accounting";
import {
  jsonResponse,
  qboProvider
} from "@packages/ee/src/accounting/providers/provider-test-fixture";
import { seedBatch } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { createInvoicedCompany } from "@tests/helpers/payment";
import { expect, test } from "@tests/helpers/test";
import { afterAll, beforeEach, vi } from "vitest";
import { postings } from "~/modules/postings.server";

registerPostings(postings);

type QboPayment = {
  Id: string;
  SyncToken?: string;
  TotalAmt: number;
  TxnDate?: string;
  PaymentRefNum?: string;
  DepositToAccountRef?: { value: string; name?: string };
  PrivateNote?: string;
  Line: { Amount: number; LinkedTxn: { TxnId: string; TxnType: string }[] }[];
};

const quickbooks = {
  payments: new Map<string, QboPayment>(),
  sent: [] as QboPayment[],
  deleted: [] as string[]
};
const realFetch = globalThis.fetch;
vi.stubGlobal(
  "fetch",
  async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (!url.host.endsWith("quickbooks.api.intuit.com"))
      return realFetch(input, init);
    const id = url.pathname.split("/payment/")[1];
    if ((init.method ?? "GET") === "GET")
      return jsonResponse({ Payment: quickbooks.payments.get(id ?? "") });
    const body = JSON.parse(String(init.body)) as QboPayment;
    if (url.searchParams.has("operation")) {
      quickbooks.deleted.push(body.Id);
      quickbooks.payments.delete(body.Id);
      return jsonResponse({ Payment: body });
    }
    const payment = {
      ...body,
      Id: `pay-${quickbooks.sent.length + 1}`,
      SyncToken: "0"
    };
    quickbooks.sent.push(payment);
    quickbooks.payments.set(payment.Id, payment);
    return jsonResponse({ Payment: payment });
  }
);
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  quickbooks.payments.clear();
  quickbooks.sent = [];
  quickbooks.deleted = [];
});

/** A company with two open USD 100 invoices QuickBooks holds. */
async function setup(db: Db, paymentDetail?: boolean) {
  const f = await createInvoicedCompany(db);
  const { companyId } = f;
  const invoices = [await f.invoice({ rate: 1 }), await f.invoice({ rate: 1 })];
  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("companyGroup")
      .set({ ownerId: "system" })
      .where("id", "=", f.groupId)
      .execute();
    await trx
      .updateTable("salesInvoice")
      .set({ currencyCode: "USD" })
      .where("id", "in", invoices)
      .execute();
    await trx
      .insertInto("sequence")
      .values({ table: "payment", name: "Payments", prefix: "PAY-", companyId })
      .execute();
    await trx
      .insertInto("externalIntegrationMapping")
      .values(
        [
          ["customer", f.customerId, "customer-1"],
          ["invoice", invoices[0]!, "inv-1"],
          ["invoice", invoices[1]!, "inv-2"]
        ].map(([entityType, entityId, externalId]) => ({
          entityType: entityType!,
          entityId: entityId!,
          externalId: externalId!,
          integration: ProviderID.QUICKBOOKS,
          companyId
        }))
      )
      .execute();
  });
  await upsertAccountMappings(f.db, {
    companyId,
    integration: ProviderID.QUICKBOOKS,
    userId: "system",
    mappings: [
      [f.account("bank"), "qbo-checking", "Checking"],
      [f.account("savings"), "qbo-savings", "Savings"]
    ].map(([accountId, externalId, externalName]) => ({
      accountId: accountId!,
      externalId: externalId!,
      externalName: externalName!
    }))
  });

  const turn = (value: boolean | undefined) =>
    f.db
      .insertInto("companyIntegration")
      .values({
        id: ProviderID.QUICKBOOKS,
        companyId,
        active: true,
        metadata: {
          settings: {
            postingSync: value === undefined ? {} : { paymentDetail: value }
          }
        } as never,
        updatedBy: "system"
      })
      .onConflict((oc) =>
        oc.columns(["id", "companyId"]).doUpdateSet((eb) => ({
          metadata: eb.ref("excluded.metadata")
        }))
      )
      .execute();
  await turn(paymentDetail);

  const syncer = () =>
    SyncFactory.getSyncer({
      database: f.db,
      companyId,
      provider: qboProvider({ companyId }),
      config: { enabled: true, direction: "two-way", owner: "accounting" },
      entityType: "payment",
      attempted: { entityType: "payment", ids: new Map() }
    });
  return {
    f,
    turn,
    push: (id: string) => syncer().pushToAccounting(id),
    pull: (id: string) => syncer().pullFromAccounting(id),
    links: async () =>
      (
        await f.db
          .selectFrom("externalIntegrationMapping")
          .select(["entityId", "externalId"])
          .where("companyId", "=", companyId)
          .where("entityType", "=", "payment")
          .orderBy("externalId")
          .execute()
      ).map((row) => [row.entityId, row.externalId]),
    /** A Posted receipt of 50 for each invoice. */
    receipt: async () => {
      const id = await f.payment({
        status: "Posted",
        amount: 100,
        rate: 1,
        noApplication: true
      });
      await seedBatch(f, async (trx) => {
        await trx
          .updateTable("payment")
          .set({ currencyCode: "USD" })
          .where("id", "=", id)
          .execute();
        await trx
          .insertInto("invoiceSettlement")
          .values(
            invoices.map((targetSalesInvoiceId) => ({
              paymentId: id,
              targetSalesInvoiceId,
              sourceAmount: 50,
              appliedAmount: 50,
              sourceExchangeRate: 1,
              targetExchangeRate: 1,
              appliedDate: "2026-09-01",
              companyId,
              createdBy: "system"
            }))
          )
          .execute();
      });
      return id;
    },
    recorded: () =>
      f.db
        .selectFrom("payment")
        .select(["bankAccount", "reference", "status"])
        .where("companyId", "=", companyId)
        .execute()
  };
}

const applied = () =>
  quickbooks.sent.map((payment) => [
    payment.TotalAmt,
    ...payment.Line.map((line) => line.LinkedTxn[0]!.TxnId).sort()
  ]);

test("a receipt over two invoices is one QuickBooks payment, and its void removes it", async ({
  db
}) => {
  const t = await setup(db, true);
  const id = await t.receipt();

  expect(await t.push(id)).toMatchObject({ status: "success" });
  expect(await t.push(id)).toMatchObject({ status: "skipped" });
  expect(applied()).toEqual([[100, "inv-1", "inv-2"]]);
  expect(await t.links()).toEqual([
    [id, expect.stringMatching(/^inv-[12]:pay-1$/)]
  ]);

  // Its own echo is the same payment, not a second one.
  const [[, remoteId]] = (await t.links()) as [[string, string]];
  await t.pull(remoteId);
  expect(await t.recorded()).toHaveLength(1);

  await seedBatch(t.f, async (trx) => {
    await trx
      .updateTable("payment")
      .set({ status: "Voided", voidedAt: "2026-09-08T00:00:00Z" })
      .where("id", "=", id)
      .execute();
  });
  expect(await t.push(id)).toMatchObject({ status: "success" });
  expect(quickbooks.deleted).toEqual(["pay-1"]);
});

test.for([
  [
    "a reference that fits is the payment's number",
    true,
    "CHK-9001",
    "CHK-9001"
  ],
  [
    "a longer reference is left out",
    true,
    "WIRE 88213 for milestone 1 of 2",
    undefined
  ],
  [
    "a reference is not sent while the setting is missing",
    undefined,
    "CHK-9001",
    undefined
  ]
] as const)("%s", async ([, paymentDetail, reference, sent], { db }) => {
  const t = await setup(db, paymentDetail);
  const id = await t.receipt();
  await t.f.db
    .updateTable("payment")
    .set({ reference })
    .where("id", "=", id)
    .where("companyId", "=", t.f.companyId)
    .execute();

  await t.push(id);
  expect(quickbooks.sent.length).toBeGreaterThan(0);
  expect(quickbooks.sent[0]!.PaymentRefNum).toBe(sent);
});

test("a receipt whose link was cleared is linked again whole", async ({
  db
}) => {
  const t = await setup(db, true);
  const id = await t.receipt();
  await t.push(id);
  const [[, remoteId]] = (await t.links()) as [[string, string]];
  await t.f.db
    .deleteFrom("externalIntegrationMapping")
    .where("companyId", "=", t.f.companyId)
    .where("entityType", "=", "payment")
    .execute();

  expect(await t.pull(remoteId)).toMatchObject({ status: "success" });
  expect(await t.links()).toEqual([[id, remoteId]]);
  await t.push(id);
  expect(quickbooks.sent).toHaveLength(1);
});

test("a receipt over two invoices is a payment each while the setting is missing", async ({
  db
}) => {
  const t = await setup(db);
  const id = await t.receipt();

  expect(await t.push(id)).toMatchObject({ status: "success" });
  expect(applied().sort()).toEqual([
    [50, "inv-1"],
    [50, "inv-2"]
  ]);
});

test("a receipt sent in part before the setting is finished the same way", async ({
  db
}) => {
  const t = await setup(db);
  const id = await t.receipt();
  await t.push(id);
  const [first] = (await t.links()) as [[string, string]];
  await t.f.db
    .deleteFrom("externalIntegrationMapping")
    .where("companyId", "=", t.f.companyId)
    .where("entityId", "=", first[0])
    .execute();
  await t.turn(true);

  await t.push(id);
  expect(applied().map(([amount]) => amount)).toEqual([50, 50, 50]);
});

const received = (change: Partial<QboPayment> = {}) => {
  const payment: QboPayment = {
    Id: "remote-1",
    TotalAmt: 100,
    TxnDate: "2026-09-07",
    PaymentRefNum: "CHK-4471",
    DepositToAccountRef: { value: "qbo-savings", name: "Savings" },
    Line: [
      { Amount: 100, LinkedTxn: [{ TxnId: "inv-1", TxnType: "Invoice" }] }
    ],
    ...change
  };
  quickbooks.payments.set(payment.Id, payment);
  return `inv-1:${payment.Id}`;
};

test("a pulled payment keeps its deposit account and check number", async ({
  db
}) => {
  const t = await setup(db, true);

  expect(await t.pull(received())).toMatchObject({ status: "success" });
  expect(await t.recorded()).toEqual([
    {
      bankAccount: t.f.account("savings"),
      reference: "CHK-4471",
      status: "Posted"
    }
  ]);
});

test("a payment deposited to an account nothing is mapped to is not recorded, and says which", async ({
  db
}) => {
  const t = await setup(db, true);
  const id = received({
    DepositToAccountRef: { value: "qbo-4", name: "Undeposited Funds" }
  });

  expect(await t.pull(id)).toMatchObject({
    status: "error",
    error: {
      errorCode: "UNMAPPED_ACCOUNTS",
      warning: true,
      message: expect.stringContaining("Undeposited Funds")
    }
  });
  expect(await t.recorded()).toEqual([]);
});

test("a pulled payment goes to the company's bank account while the setting is missing", async ({
  db
}) => {
  const t = await setup(db);

  expect(await t.pull(received())).toMatchObject({ status: "success" });
  expect(await t.recorded()).toEqual([
    {
      bankAccount: t.f.account("bank"),
      reference: "remote-1",
      status: "Posted"
    }
  ]);
});

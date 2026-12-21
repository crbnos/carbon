// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// Payments between Carbon and an accounting provider, both ways, over the real
// Rillet syncer and posting. Rillet's HTTP API is the one faked boundary. The
// decisions are tested by value in packages/ee/src/accounting/core
// (payment-application.test.ts, payment-syncer.test.ts).

import { registerPostings } from "@carbon/api/postings.server";
import {
  DEFAULT_SYNC_CONFIG,
  RilletPaymentSyncer,
  RilletProvider,
  upsertAccountMappings,
  upsertLocalPaymentDraft
} from "@carbon/ee/accounting";
import { seedBatch } from "@tests/helpers/company";
import { type Db } from "@tests/helpers/database";
import {
  type InvoicedCompany,
  createInvoicedCompany
} from "@tests/helpers/payment";
import { expect, test } from "@tests/helpers/test";
import { afterAll, beforeEach, vi } from "vitest";
import { postings } from "~/modules/postings.server";

// A pulled payment posts through `post-payment`, which the app registers at
// start.
registerPostings(postings);

type RemotePayment = {
  id: string;
  document: string;
  status: string;
  amount: { amount: string; currency: string };
  date: string;
  updated_at: string;
};

/** Rillet's payments: a create replays the payment its Idempotency-Key made,
 *  and a delete of one that is gone answers 404, as Rillet does. */
const rillet = {
  payments: [] as RemotePayment[],
  byKey: new Map<string, RemotePayment>(),
  /** Documents whose next create fails: before Rillet acts, or after. */
  failNextCreate: new Map<string, "refused" | "response lost">(),
  failNextDelete: new Set<string>(),
  reset() {
    this.payments = [];
    this.byKey.clear();
    this.failNextCreate.clear();
    this.failNextDelete.clear();
  },
  record(document: string, payment: Partial<RemotePayment> = {}) {
    const row = {
      id: `rp-${this.payments.length + 1}-${crypto.randomUUID()}`,
      document,
      status: "SUCCESSFUL",
      amount: { amount: "100.00", currency: "USD" },
      date: "2026-09-07",
      updated_at: "2026-09-07T10:00:00Z",
      ...payment
    };
    this.payments.push(row);
    return row;
  },
  paid(document: string) {
    return this.payments
      .filter((payment) => payment.document === document)
      .map((payment) => payment.amount.amount);
  },
  handle(method: string, path: string, init: RequestInit): Response {
    const [, collection, documentId, , paymentId] = path.split("/");
    const document = `${collection}/${documentId}`;
    if (method === "GET") {
      return Response.json({
        payments: this.payments.filter((row) => row.document === document)
      });
    }
    if (method === "DELETE") {
      if (this.failNextDelete.delete(document))
        return Response.json({ message: "cleared payment" }, { status: 409 });
      const found = this.payments.findIndex((row) => row.id === paymentId);
      if (found < 0) return new Response(null, { status: 404 });
      this.payments.splice(found, 1);
      return new Response(null, { status: 204 });
    }
    const failure = this.failNextCreate.get(document);
    this.failNextCreate.delete(document);
    if (failure === "refused")
      return Response.json({ message: "refused" }, { status: 422 });
    const key = new Headers(init.headers).get("Idempotency-Key")!;
    const payment =
      this.byKey.get(key) ??
      this.record(document, JSON.parse(String(init.body)));
    this.byKey.set(key, payment);
    if (failure === "response lost") throw new TypeError("socket hang up");
    return Response.json(payment);
  }
};

const realFetch = globalThis.fetch;
vi.stubGlobal("fetch", async (input: RequestInfo, init: RequestInit = {}) => {
  const url = new URL(String(input instanceof Request ? input.url : input));
  return url.host === "api.rillet.com"
    ? rillet.handle(init.method ?? "GET", url.pathname, init)
    : realFetch(input, init);
});
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => rillet.reset());

async function createSync(db: Db) {
  const f = await createInvoicedCompany(db);
  await f.db
    .updateTable("companyGroup")
    .set({ ownerId: "system" })
    .where("id", "=", f.groupId)
    .execute();
  await f.db
    .insertInto("sequence")
    .values({
      table: "payment",
      name: "Payments",
      prefix: "PAY-",
      companyId: f.companyId
    })
    .execute();
  await upsertAccountMappings(f.db, {
    companyId: f.companyId,
    integration: "rillet",
    userId: "system",
    mappings: [
      {
        accountId: f.account("bank"),
        externalId: "rillet-bank",
        externalCode: "1000",
        externalName: "Bank"
      }
    ]
  });
  return f;
}

/** A new provider and syncer per run, as each sync job builds its own. */
function syncer(f: InvoicedCompany) {
  return new RilletPaymentSyncer({
    database: f.db,
    companyId: f.companyId,
    provider: new RilletProvider({
      companyId: f.companyId,
      credentials: {
        type: "apiKey",
        apiKey: "test",
        environment: "production"
      },
      syncConfig: DEFAULT_SYNC_CONFIG
    }),
    config: { enabled: true, direction: "two-way", owner: "accounting" },
    entityType: "payment"
  });
}

async function map(
  f: InvoicedCompany,
  entityType: string,
  entityId: string,
  externalId: string,
  row: { integration?: string; metadata?: Record<string, unknown> } = {}
) {
  await f.db
    .insertInto("externalIntegrationMapping")
    .values({
      entityType,
      entityId,
      externalId,
      integration: row.integration ?? "rillet",
      metadata: (row.metadata ?? null) as never,
      companyId: f.companyId
    })
    .execute();
}

async function mappings(f: InvoicedCompany, entityType = "payment") {
  return f.db
    .selectFrom("externalIntegrationMapping")
    .select(["entityId", "externalId", "integration", "metadata"])
    .where("companyId", "=", f.companyId)
    .where("entityType", "=", entityType)
    .orderBy("entityId")
    .execute();
}

/** An open USD 100 invoice. */
async function usdInvoice(f: InvoicedCompany) {
  const id = await f.invoice({ rate: 1 });
  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("salesInvoice")
      .set({ currencyCode: "USD" })
      .where("id", "=", id)
      .execute();
  });
  return id;
}

async function payments(f: InvoicedCompany) {
  return f.db
    .selectFrom("payment")
    .select(["id", "status", "totalAmount", "customerId", "journalId"])
    .where("companyId", "=", f.companyId)
    .execute();
}

async function settlements(f: InvoicedCompany, paymentId: string) {
  return f.db
    .selectFrom("invoiceSettlement")
    .select(["targetSalesInvoiceId", "appliedAmount", "sourceAmount"])
    .where("companyId", "=", f.companyId)
    .where("paymentId", "=", paymentId)
    .execute();
}

async function openBalance(f: InvoicedCompany, invoiceId: string) {
  const invoice = await f.db
    .selectFrom("salesInvoices")
    .select("balance")
    .where("id", "=", invoiceId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  return Number(invoice.balance);
}

/** A Posted receipt Carbon holds for `invoiceIds`, 50 each. */
async function postedReceipt(f: InvoicedCompany, invoiceIds: string[]) {
  const id = await f.payment({
    status: "Posted",
    amount: 50 * invoiceIds.length,
    rate: 1,
    noApplication: true
  });
  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("payment")
      .set({ currencyCode: "USD" })
      .where("id", "=", id)
      .execute();
    if (invoiceIds.length === 0) return;
    await trx
      .insertInto("invoiceSettlement")
      .values(
        invoiceIds.map((targetSalesInvoiceId) => ({
          paymentId: id,
          targetSalesInvoiceId,
          sourceAmount: 50,
          appliedAmount: 50,
          sourceExchangeRate: 1,
          targetExchangeRate: 1,
          appliedDate: "2026-09-01",
          companyId: f.companyId,
          createdBy: "system"
        }))
      )
      .execute();
  });
  return id;
}

async function voidReceipt(f: InvoicedCompany, id: string) {
  await seedBatch(f, async (trx) => {
    await trx
      .updateTable("payment")
      .set({ status: "Voided", voidedAt: "2026-09-08T00:00:00Z" })
      .where("id", "=", id)
      .execute();
  });
}

// ---------------------------------------------------------------------------
// Pull: provider → Carbon
// ---------------------------------------------------------------------------

test("a provider payment settles its invoice once, and its failure reverses it", async ({
  db
}) => {
  const sync = await createSync(db);
  const invoiceId = await usdInvoice(sync);
  await map(sync, "invoice", invoiceId, "doc-1");
  const remote = rillet.record("invoices/doc-1");
  const entityId = `doc-1:${remote.id}`;

  await expect(
    syncer(sync).pullFromAccounting(entityId)
  ).resolves.toMatchObject({ status: "success" });
  const [payment] = await payments(sync);
  expect(payment).toMatchObject({
    status: "Posted",
    totalAmount: 100,
    customerId: sync.customerId,
    journalId: expect.any(String)
  });
  expect(await settlements(sync, payment!.id)).toEqual([
    {
      targetSalesInvoiceId: invoiceId,
      appliedAmount: 100,
      sourceAmount: 100
    }
  ]);
  expect(await openBalance(sync, invoiceId)).toBe(0);

  // Rillet touches the payment again (a reconcile): nothing is re-drafted.
  remote.status = "RECONCILED";
  remote.updated_at = "2026-09-08T10:00:00Z";
  await expect(
    syncer(sync).pullFromAccounting(entityId)
  ).resolves.toMatchObject({ status: "success", localId: payment!.id });
  expect(await payments(sync)).toEqual([payment]);
  expect(await settlements(sync, payment!.id)).toHaveLength(1);

  remote.status = "FAILED";
  remote.updated_at = "2026-09-09T10:00:00Z";
  await expect(
    syncer(sync).pullFromAccounting(entityId)
  ).resolves.toMatchObject({ status: "success" });
  expect(await payments(sync)).toMatchObject([
    { id: payment!.id, status: "Voided" }
  ]);
  expect(await openBalance(sync, invoiceId)).toBe(100);
});

test("a payment Carbon pushed comes back as itself, not as a second payment", async ({
  db
}) => {
  const sync = await createSync(db);
  const invoiceIds = [await usdInvoice(sync), await usdInvoice(sync)];
  await map(sync, "invoice", invoiceIds[0]!, "doc-1");
  await map(sync, "invoice", invoiceIds[1]!, "doc-2");
  const paymentId = await postedReceipt(sync, invoiceIds);
  await syncer(sync).pushToAccounting(paymentId);
  const before = await mappings(sync);
  for (const remote of rillet.payments) {
    remote.updated_at = "2027-01-01T00:00:00Z";
    await expect(
      syncer(sync).pullFromAccounting(
        `${remote.document.replace("invoices/", "")}:${remote.id}`
      )
    ).resolves.toMatchObject({ status: "success", localId: paymentId });
  }
  expect(await payments(sync)).toMatchObject([
    { id: paymentId, status: "Posted" }
  ]);
  // The origin stamp a later void needs is still there.
  expect(await mappings(sync)).toEqual(before);
});

test("a provider document mapped in another company or for another provider settles nothing here", async ({
  db
}) => {
  const sync = await createSync(db);
  const other = await createSync(db);
  const otherInvoice = await usdInvoice(other);
  await map(other, "invoice", otherInvoice, "doc-1");
  await map(sync, "invoice", await usdInvoice(sync), "doc-1", {
    integration: "xero"
  });
  await map(sync, "bill", "purchase-invoice", "doc-1");
  const remote = rillet.record("invoices/doc-1");
  await expect(
    syncer(sync).pullFromAccounting(`doc-1:${remote.id}`)
  ).resolves.toMatchObject({ status: "skipped" });
  expect(await payments(sync)).toEqual([]);
  expect(await payments(other)).toEqual([]);
  expect(await openBalance(other, otherInvoice)).toBe(100);
});

test("the draft reads its own company's and provider's rows among others'", async ({
  db
}) => {
  const sync = await createSync(db);
  const other = await createSync(db);
  const invoiceId = await usdInvoice(sync);
  await map(sync, "invoice", invoiceId, "doc-1");
  await map(sync, "invoice", await usdInvoice(sync), "doc-1", {
    integration: "xero"
  });
  await map(sync, "bill", "purchase-invoice", "doc-1");
  await map(other, "invoice", await usdInvoice(other), "doc-1");
  const otherPayment = await postedReceipt(other, []);
  await map(other, "payment", otherPayment, "doc-1:pay-1");
  await map(sync, "payment", await postedReceipt(sync, []), "doc-1:pay-1", {
    integration: "xero"
  });
  const { paymentRowId, postAction } = await draft(sync, "doc-1", "pay-1");
  expect(postAction).toBe("post");
  expect(await settlements(sync, paymentRowId)).toEqual([
    {
      targetSalesInvoiceId: invoiceId,
      appliedAmount: 100,
      sourceAmount: 100
    }
  ]);
  expect(await payments(other)).toMatchObject([{ id: otherPayment }]);
});

test("a mapping that names another company's invoice is refused, and nothing is written", async ({
  db
}) => {
  const sync = await createSync(db);
  const other = await createSync(db);
  const otherInvoice = await usdInvoice(other);
  await map(sync, "invoice", otherInvoice, "doc-1");
  await expect(draft(sync, "doc-1", "pay-1")).rejects.toThrow(
    `Mapped invoice ${otherInvoice} is missing`
  );
  expect(await payments(sync)).toEqual([]);
  expect(await payments(other)).toEqual([]);
});

test("another group's currency does not lend its precision", async ({ db }) => {
  const sync = await createSync(db);
  await createSync(db);
  await map(sync, "invoice", await usdInvoice(sync), "doc-1");
  await sync.db
    .deleteFrom("currency")
    .where("code", "=", "USD")
    .where("companyGroupId", "=", sync.groupId)
    .execute();
  await expect(draft(sync, "doc-1", "pay-1")).rejects.toThrow(
    "Payment currency precision is required"
  );
  expect(await payments(sync)).toEqual([]);
});

/** The draft write alone: past `shouldSync`, before posting. */
function draft(
  f: InvoicedCompany,
  documentRemoteId: string,
  paymentRemoteId: string
) {
  return f.db.transaction().execute((tx) =>
    upsertLocalPaymentDraft(tx, {
      providerId: "rillet",
      companyId: f.companyId,
      actorId: "system",
      bankAccount: f.account("bank"),
      paymentMappingId: `${documentRemoteId}:${paymentRemoteId}`,
      getNextReadableId: async () => `PAY-${crypto.randomUUID()}`,
      normalized: {
        family: "ar",
        documentRemoteId,
        paymentRemoteId,
        amount: 100,
        currencyCode: "USD",
        exchangeRate: 1,
        paidDate: "2026-09-07",
        reference: paymentRemoteId,
        status: "settled"
      }
    })
  );
}

// ---------------------------------------------------------------------------
// Push: Carbon → provider
// ---------------------------------------------------------------------------

test("a Posted payment pays each document it settles once, however often it is pushed", async ({
  db
}) => {
  const sync = await createSync(db);
  const invoiceIds = [await usdInvoice(sync), await usdInvoice(sync)].sort();
  await map(sync, "invoice", invoiceIds[0]!, "doc-1");
  await map(sync, "invoice", invoiceIds[1]!, "doc-2");
  const paymentId = await postedReceipt(sync, invoiceIds);

  for (let run = 0; run < 2; run++) {
    await expect(
      syncer(sync).pushToAccounting(paymentId)
    ).resolves.toMatchObject({ status: "success" });
    expect(rillet.paid("invoices/doc-1")).toEqual(["50.00"]);
    expect(rillet.paid("invoices/doc-2")).toEqual(["50.00"]);
  }
  expect(await mappings(sync)).toEqual(
    rillet.payments.map((remote, i) => ({
      entityId: `${paymentId}:${invoiceIds[i]}`,
      externalId: `doc-${i + 1}:${remote.id}`,
      integration: "rillet",
      metadata: { origin: "carbon" }
    }))
  );
});

test("a push that fails part-way keeps what it paid and pays only the rest on retry", async ({
  db
}) => {
  const sync = await createSync(db);
  const invoiceIds = [await usdInvoice(sync), await usdInvoice(sync)].sort();
  await map(sync, "invoice", invoiceIds[0]!, "doc-1");
  await map(sync, "invoice", invoiceIds[1]!, "doc-2");
  const paymentId = await postedReceipt(sync, invoiceIds);

  rillet.failNextCreate.set("invoices/doc-2", "refused");
  await expect(syncer(sync).pushToAccounting(paymentId)).resolves.toMatchObject(
    { status: "error" }
  );
  expect(await mappings(sync)).toMatchObject([
    { entityId: `${paymentId}:${invoiceIds[0]}` }
  ]);

  // Past Rillet's 24-hour replay window only the mapping stops a second
  // payment.
  rillet.byKey.clear();
  await expect(syncer(sync).pushToAccounting(paymentId)).resolves.toMatchObject(
    { status: "success" }
  );
  expect(rillet.paid("invoices/doc-1")).toEqual(["50.00"]);
  expect(rillet.paid("invoices/doc-2")).toEqual(["50.00"]);
});

test("a retry after Rillet's response was lost pays nothing twice", async ({
  db
}) => {
  const sync = await createSync(db);
  const invoiceId = await usdInvoice(sync);
  await map(sync, "invoice", invoiceId, "doc-1");
  const paymentId = await postedReceipt(sync, [invoiceId]);

  rillet.failNextCreate.set("invoices/doc-1", "response lost");
  await expect(syncer(sync).pushToAccounting(paymentId)).resolves.toMatchObject(
    { status: "error" }
  );
  expect(await mappings(sync)).toEqual([]);

  await expect(syncer(sync).pushToAccounting(paymentId)).resolves.toMatchObject(
    { status: "success" }
  );
  expect(rillet.paid("invoices/doc-1")).toEqual(["50.00"]);
  expect(await mappings(sync)).toMatchObject([
    {
      entityId: paymentId,
      externalId: `doc-1:${rillet.payments[0]!.id}`
    }
  ]);
});

test("a payment the provider recorded is not pushed back", async ({ db }) => {
  const sync = await createSync(db);
  const invoiceId = await usdInvoice(sync);
  await map(sync, "invoice", invoiceId, "doc-1");
  const paymentId = await postedReceipt(sync, [invoiceId]);
  await map(sync, "payment", paymentId, "doc-1:rillet-payment");
  await expect(syncer(sync).pushToAccounting(paymentId)).resolves.toMatchObject(
    { status: "skipped" }
  );
  expect(rillet.payments).toEqual([]);
});

test("another company's payment is not pushed", async ({ db }) => {
  const sync = await createSync(db);
  const other = await createSync(db);
  const invoiceId = await usdInvoice(other);
  await map(sync, "invoice", invoiceId, "doc-1");
  const paymentId = await postedReceipt(other, [invoiceId]);
  await expect(syncer(sync).pushToAccounting(paymentId)).resolves.toMatchObject(
    {
      status: "error",
      error: `Payment ${paymentId} not found in Carbon`
    }
  );
  expect(rillet.payments).toEqual([]);
});

test("voiding a payment deletes the provider payments it pushed and no others", async ({
  db
}) => {
  const sync = await createSync(db);
  const other = await createSync(db);
  const invoiceIds = [await usdInvoice(sync), await usdInvoice(sync)].sort();
  await map(sync, "invoice", invoiceIds[0]!, "doc-1");
  await map(sync, "invoice", invoiceIds[1]!, "doc-2");
  const paymentId = await postedReceipt(sync, invoiceIds);
  await syncer(sync).pushToAccounting(paymentId);

  // The same payment id elsewhere, another provider's payment, a payment
  // whose id starts with this one's, and one the provider recorded.
  const untouched = ["a", "b", "c", "d"].map((key) =>
    rillet.record(`invoices/kept-${key}`)
  );
  const external = (i: number) => `kept-${"abcd"[i]}:${untouched[i]!.id}`;
  const carbon = { metadata: { origin: "carbon" } };
  await map(other, "payment", paymentId, external(0), carbon);
  await map(sync, "payment", paymentId, external(1), {
    ...carbon,
    integration: "xero"
  });
  await map(sync, "payment", `${paymentId}-2`, external(2), carbon);
  await map(sync, "payment", `${paymentId}:${sync.invoiceId}`, external(3));

  await voidReceipt(sync, paymentId);
  await expect(syncer(sync).pushToAccounting(paymentId)).resolves.toMatchObject(
    { status: "success", action: "deleted" }
  );
  expect(rillet.payments).toEqual(untouched);
  expect(
    (await mappings(sync))
      .filter((row) => (row.metadata as { voided?: true })?.voided)
      .map((row) => row.entityId)
  ).toEqual(invoiceIds.map((id) => `${paymentId}:${id}`));
  expect((await mappings(other))[0]?.metadata).toEqual({
    origin: "carbon"
  });
});

test("a void that fails part-way reverses the rest on retry, and then no more", async ({
  db
}) => {
  const sync = await createSync(db);
  const invoiceIds = [await usdInvoice(sync), await usdInvoice(sync)].sort();
  await map(sync, "invoice", invoiceIds[0]!, "doc-1");
  await map(sync, "invoice", invoiceIds[1]!, "doc-2");
  const paymentId = await postedReceipt(sync, invoiceIds);
  await syncer(sync).pushToAccounting(paymentId);
  await voidReceipt(sync, paymentId);

  rillet.failNextDelete.add("invoices/doc-2");
  await expect(syncer(sync).pushToAccounting(paymentId)).resolves.toMatchObject(
    { status: "error" }
  );
  expect((await mappings(sync)).map((row) => row.metadata)).toEqual([
    { origin: "carbon" },
    { origin: "carbon" }
  ]);

  await expect(syncer(sync).pushToAccounting(paymentId)).resolves.toMatchObject(
    { status: "success", action: "deleted" }
  );
  expect(rillet.payments).toEqual([]);
  const voided = { origin: "carbon", voided: true };
  expect((await mappings(sync)).map((row) => row.metadata)).toEqual([
    voided,
    voided
  ]);

  // A voided mapping is never deleted again.
  rillet.failNextDelete.add("invoices/doc-1").add("invoices/doc-2");
  await expect(syncer(sync).pushToAccounting(paymentId)).resolves.toMatchObject(
    { status: "success", action: "deleted" }
  );
});

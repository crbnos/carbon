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
import { sql } from "kysely";
import { afterAll, beforeEach, expect, vi } from "vitest";
import { postings } from "~/modules/postings.server";
import { databaseTest } from "../../fixtures/local-database";
import { paymentFixture } from "../../fixtures/payment";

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

type Fixture = Awaited<ReturnType<typeof paymentFixture>>;

async function syncFixture() {
  const f = await paymentFixture();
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
function syncer(f: Fixture) {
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
  f: Fixture,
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

async function mappings(f: Fixture, entityType = "payment") {
  return f.db
    .selectFrom("externalIntegrationMapping")
    .select(["entityId", "externalId", "integration", "metadata"])
    .where("companyId", "=", f.companyId)
    .where("entityType", "=", entityType)
    .orderBy("entityId")
    .execute();
}

/** An open USD 100 invoice. */
async function usdInvoice(f: Fixture) {
  const id = await f.invoice({ rate: 1 });
  await f.db.transaction().execute(async (trx) => {
    await sql`SET LOCAL "app.sync_in_progress" = 'true'`.execute(trx);
    await trx
      .updateTable("salesInvoice")
      .set({ currencyCode: "USD" })
      .where("id", "=", id)
      .execute();
  });
  return id;
}

async function payments(f: Fixture) {
  return f.db
    .selectFrom("payment")
    .select(["id", "status", "totalAmount", "customerId", "journalId"])
    .where("companyId", "=", f.companyId)
    .execute();
}

async function settlements(f: Fixture, paymentId: string) {
  return f.db
    .selectFrom("invoiceSettlement")
    .select(["targetSalesInvoiceId", "appliedAmount", "sourceAmount"])
    .where("companyId", "=", f.companyId)
    .where("paymentId", "=", paymentId)
    .execute();
}

async function openBalance(f: Fixture, invoiceId: string) {
  const invoice = await f.db
    .selectFrom("salesInvoices")
    .select("balance")
    .where("id", "=", invoiceId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
  return Number(invoice.balance);
}

/** A Posted receipt Carbon holds for `invoiceIds`, 50 each. */
async function postedReceipt(f: Fixture, invoiceIds: string[]) {
  const id = await f.payment({
    status: "Posted",
    amount: 50 * invoiceIds.length,
    rate: 1,
    noApplication: true
  });
  await f.db.transaction().execute(async (trx) => {
    await sql`SET LOCAL "app.sync_in_progress" = 'true'`.execute(trx);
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

async function voidReceipt(f: Fixture, id: string) {
  await f.db.transaction().execute(async (trx) => {
    await sql`SET LOCAL "app.sync_in_progress" = 'true'`.execute(trx);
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

databaseTest(
  "a provider payment settles its invoice once, and its failure reverses it",
  async () => {
    const f = await syncFixture();
    try {
      const invoiceId = await usdInvoice(f);
      await map(f, "invoice", invoiceId, "doc-1");
      const remote = rillet.record("invoices/doc-1");
      const entityId = `doc-1:${remote.id}`;

      await expect(
        syncer(f).pullFromAccounting(entityId)
      ).resolves.toMatchObject({ status: "success" });
      const [payment] = await payments(f);
      expect(payment).toMatchObject({
        status: "Posted",
        totalAmount: 100,
        customerId: f.customerId,
        journalId: expect.any(String)
      });
      expect(await settlements(f, payment!.id)).toEqual([
        {
          targetSalesInvoiceId: invoiceId,
          appliedAmount: 100,
          sourceAmount: 100
        }
      ]);
      expect(await openBalance(f, invoiceId)).toBe(0);

      // Rillet touches the payment again (a reconcile): nothing is re-drafted.
      remote.status = "RECONCILED";
      remote.updated_at = "2026-09-08T10:00:00Z";
      await expect(
        syncer(f).pullFromAccounting(entityId)
      ).resolves.toMatchObject({ status: "success", localId: payment!.id });
      expect(await payments(f)).toEqual([payment]);
      expect(await settlements(f, payment!.id)).toHaveLength(1);

      remote.status = "FAILED";
      remote.updated_at = "2026-09-09T10:00:00Z";
      await expect(
        syncer(f).pullFromAccounting(entityId)
      ).resolves.toMatchObject({ status: "success" });
      expect(await payments(f)).toMatchObject([
        { id: payment!.id, status: "Voided" }
      ]);
      expect(await openBalance(f, invoiceId)).toBe(100);
    } finally {
      await f.cleanup();
    }
  }
);

databaseTest(
  "a payment Carbon pushed comes back as itself, not as a second payment",
  async () => {
    const f = await syncFixture();
    try {
      const invoiceIds = [await usdInvoice(f), await usdInvoice(f)];
      await map(f, "invoice", invoiceIds[0]!, "doc-1");
      await map(f, "invoice", invoiceIds[1]!, "doc-2");
      const paymentId = await postedReceipt(f, invoiceIds);
      await syncer(f).pushToAccounting(paymentId);
      const before = await mappings(f);
      for (const remote of rillet.payments) {
        remote.updated_at = "2027-01-01T00:00:00Z";
        await expect(
          syncer(f).pullFromAccounting(
            `${remote.document.replace("invoices/", "")}:${remote.id}`
          )
        ).resolves.toMatchObject({ status: "success", localId: paymentId });
      }
      expect(await payments(f)).toMatchObject([
        { id: paymentId, status: "Posted" }
      ]);
      // The origin stamp a later void needs is still there.
      expect(await mappings(f)).toEqual(before);
    } finally {
      await f.cleanup();
    }
  }
);

databaseTest(
  "a provider document mapped in another company or for another provider settles nothing here",
  async () => {
    const f = await syncFixture();
    const other = await syncFixture();
    try {
      const otherInvoice = await usdInvoice(other);
      await map(other, "invoice", otherInvoice, "doc-1");
      await map(f, "invoice", await usdInvoice(f), "doc-1", {
        integration: "xero"
      });
      await map(f, "bill", "purchase-invoice", "doc-1");
      const remote = rillet.record("invoices/doc-1");
      await expect(
        syncer(f).pullFromAccounting(`doc-1:${remote.id}`)
      ).resolves.toMatchObject({ status: "skipped" });
      expect(await payments(f)).toEqual([]);
      expect(await payments(other)).toEqual([]);
      expect(await openBalance(other, otherInvoice)).toBe(100);
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  }
);

databaseTest(
  "the draft reads its own company's and provider's rows among others'",
  async () => {
    const f = await syncFixture();
    const other = await syncFixture();
    try {
      const invoiceId = await usdInvoice(f);
      await map(f, "invoice", invoiceId, "doc-1");
      await map(f, "invoice", await usdInvoice(f), "doc-1", {
        integration: "xero"
      });
      await map(f, "bill", "purchase-invoice", "doc-1");
      await map(other, "invoice", await usdInvoice(other), "doc-1");
      const otherPayment = await postedReceipt(other, []);
      await map(other, "payment", otherPayment, "doc-1:pay-1");
      await map(f, "payment", await postedReceipt(f, []), "doc-1:pay-1", {
        integration: "xero"
      });
      const { paymentRowId, postAction } = await draft(f, "doc-1", "pay-1");
      expect(postAction).toBe("post");
      expect(await settlements(f, paymentRowId)).toEqual([
        {
          targetSalesInvoiceId: invoiceId,
          appliedAmount: 100,
          sourceAmount: 100
        }
      ]);
      expect(await payments(other)).toMatchObject([{ id: otherPayment }]);
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  }
);

databaseTest(
  "a mapping that names another company's invoice is refused, and nothing is written",
  async () => {
    const f = await syncFixture();
    const other = await syncFixture();
    try {
      const otherInvoice = await usdInvoice(other);
      await map(f, "invoice", otherInvoice, "doc-1");
      await expect(draft(f, "doc-1", "pay-1")).rejects.toThrow(
        `Mapped invoice ${otherInvoice} is missing`
      );
      expect(await payments(f)).toEqual([]);
      expect(await payments(other)).toEqual([]);
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  }
);

databaseTest(
  "another group's currency does not lend its precision",
  async () => {
    const f = await syncFixture();
    const other = await syncFixture();
    try {
      await map(f, "invoice", await usdInvoice(f), "doc-1");
      await f.db
        .deleteFrom("currency")
        .where("code", "=", "USD")
        .where("companyGroupId", "=", f.groupId)
        .execute();
      await expect(draft(f, "doc-1", "pay-1")).rejects.toThrow(
        "Payment currency precision is required"
      );
      expect(await payments(f)).toEqual([]);
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  }
);

/** The draft write alone: past `shouldSync`, before posting. */
function draft(f: Fixture, documentRemoteId: string, paymentRemoteId: string) {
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

databaseTest(
  "a Posted payment pays each document it settles once, however often it is pushed",
  async () => {
    const f = await syncFixture();
    try {
      const invoiceIds = [await usdInvoice(f), await usdInvoice(f)].sort();
      await map(f, "invoice", invoiceIds[0]!, "doc-1");
      await map(f, "invoice", invoiceIds[1]!, "doc-2");
      const paymentId = await postedReceipt(f, invoiceIds);

      for (let run = 0; run < 2; run++) {
        await expect(
          syncer(f).pushToAccounting(paymentId)
        ).resolves.toMatchObject({ status: "success" });
        expect(rillet.paid("invoices/doc-1")).toEqual(["50.00"]);
        expect(rillet.paid("invoices/doc-2")).toEqual(["50.00"]);
      }
      expect(await mappings(f)).toEqual(
        rillet.payments.map((remote, i) => ({
          entityId: `${paymentId}:${invoiceIds[i]}`,
          externalId: `doc-${i + 1}:${remote.id}`,
          integration: "rillet",
          metadata: { origin: "carbon" }
        }))
      );
    } finally {
      await f.cleanup();
    }
  }
);

databaseTest(
  "a push that fails part-way keeps what it paid and pays only the rest on retry",
  async () => {
    const f = await syncFixture();
    try {
      const invoiceIds = [await usdInvoice(f), await usdInvoice(f)].sort();
      await map(f, "invoice", invoiceIds[0]!, "doc-1");
      await map(f, "invoice", invoiceIds[1]!, "doc-2");
      const paymentId = await postedReceipt(f, invoiceIds);

      rillet.failNextCreate.set("invoices/doc-2", "refused");
      await expect(
        syncer(f).pushToAccounting(paymentId)
      ).resolves.toMatchObject({ status: "error" });
      expect(await mappings(f)).toMatchObject([
        { entityId: `${paymentId}:${invoiceIds[0]}` }
      ]);

      // Past Rillet's 24-hour replay window only the mapping stops a second
      // payment.
      rillet.byKey.clear();
      await expect(
        syncer(f).pushToAccounting(paymentId)
      ).resolves.toMatchObject({ status: "success" });
      expect(rillet.paid("invoices/doc-1")).toEqual(["50.00"]);
      expect(rillet.paid("invoices/doc-2")).toEqual(["50.00"]);
    } finally {
      await f.cleanup();
    }
  }
);

databaseTest(
  "a retry after Rillet's response was lost pays nothing twice",
  async () => {
    const f = await syncFixture();
    try {
      const invoiceId = await usdInvoice(f);
      await map(f, "invoice", invoiceId, "doc-1");
      const paymentId = await postedReceipt(f, [invoiceId]);

      rillet.failNextCreate.set("invoices/doc-1", "response lost");
      await expect(
        syncer(f).pushToAccounting(paymentId)
      ).resolves.toMatchObject({ status: "error" });
      expect(await mappings(f)).toEqual([]);

      await expect(
        syncer(f).pushToAccounting(paymentId)
      ).resolves.toMatchObject({ status: "success" });
      expect(rillet.paid("invoices/doc-1")).toEqual(["50.00"]);
      expect(await mappings(f)).toMatchObject([
        {
          entityId: paymentId,
          externalId: `doc-1:${rillet.payments[0]!.id}`
        }
      ]);
    } finally {
      await f.cleanup();
    }
  }
);

databaseTest(
  "a payment the provider recorded is not pushed back",
  async () => {
    const f = await syncFixture();
    try {
      const invoiceId = await usdInvoice(f);
      await map(f, "invoice", invoiceId, "doc-1");
      const paymentId = await postedReceipt(f, [invoiceId]);
      await map(f, "payment", paymentId, "doc-1:rillet-payment");
      await expect(
        syncer(f).pushToAccounting(paymentId)
      ).resolves.toMatchObject({ status: "skipped" });
      expect(rillet.payments).toEqual([]);
    } finally {
      await f.cleanup();
    }
  }
);

databaseTest("another company's payment is not pushed", async () => {
  const f = await syncFixture();
  const other = await syncFixture();
  try {
    const invoiceId = await usdInvoice(other);
    await map(f, "invoice", invoiceId, "doc-1");
    const paymentId = await postedReceipt(other, [invoiceId]);
    await expect(
      syncer(f).pushToAccounting(paymentId)
    ).resolves.toMatchObject({
      status: "error",
      error: `Payment ${paymentId} not found in Carbon`
    });
    expect(rillet.payments).toEqual([]);
  } finally {
    await f.cleanup();
    await other.cleanup();
  }
});

databaseTest(
  "voiding a payment deletes the provider payments it pushed and no others",
  async () => {
    const f = await syncFixture();
    const other = await syncFixture();
    try {
      const invoiceIds = [await usdInvoice(f), await usdInvoice(f)].sort();
      await map(f, "invoice", invoiceIds[0]!, "doc-1");
      await map(f, "invoice", invoiceIds[1]!, "doc-2");
      const paymentId = await postedReceipt(f, invoiceIds);
      await syncer(f).pushToAccounting(paymentId);

      // The same payment id elsewhere, another provider's payment, a payment
      // whose id starts with this one's, and one the provider recorded.
      const untouched = ["a", "b", "c", "d"].map((key) =>
        rillet.record(`invoices/kept-${key}`)
      );
      const external = (i: number) => `kept-${"abcd"[i]}:${untouched[i]!.id}`;
      const carbon = { metadata: { origin: "carbon" } };
      await map(other, "payment", paymentId, external(0), carbon);
      await map(f, "payment", paymentId, external(1), {
        ...carbon,
        integration: "xero"
      });
      await map(f, "payment", `${paymentId}-2`, external(2), carbon);
      await map(f, "payment", `${paymentId}:${f.invoiceId}`, external(3));

      await voidReceipt(f, paymentId);
      await expect(
        syncer(f).pushToAccounting(paymentId)
      ).resolves.toMatchObject({ status: "success", action: "deleted" });
      expect(rillet.payments).toEqual(untouched);
      expect(
        (await mappings(f))
          .filter((row) => (row.metadata as { voided?: true })?.voided)
          .map((row) => row.entityId)
      ).toEqual(invoiceIds.map((id) => `${paymentId}:${id}`));
      expect((await mappings(other))[0]?.metadata).toEqual({
        origin: "carbon"
      });
    } finally {
      await f.cleanup();
      await other.cleanup();
    }
  }
);

databaseTest(
  "a void that fails part-way reverses the rest on retry, and then no more",
  async () => {
    const f = await syncFixture();
    try {
      const invoiceIds = [await usdInvoice(f), await usdInvoice(f)].sort();
      await map(f, "invoice", invoiceIds[0]!, "doc-1");
      await map(f, "invoice", invoiceIds[1]!, "doc-2");
      const paymentId = await postedReceipt(f, invoiceIds);
      await syncer(f).pushToAccounting(paymentId);
      await voidReceipt(f, paymentId);

      rillet.failNextDelete.add("invoices/doc-2");
      await expect(
        syncer(f).pushToAccounting(paymentId)
      ).resolves.toMatchObject({ status: "error" });
      expect(
        (await mappings(f)).map((row) => row.metadata)
      ).toEqual([{ origin: "carbon" }, { origin: "carbon" }]);

      await expect(
        syncer(f).pushToAccounting(paymentId)
      ).resolves.toMatchObject({ status: "success", action: "deleted" });
      expect(rillet.payments).toEqual([]);
      const voided = { origin: "carbon", voided: true };
      expect((await mappings(f)).map((row) => row.metadata)).toEqual([
        voided,
        voided
      ]);

      // A voided mapping is never deleted again.
      rillet.failNextDelete.add("invoices/doc-1").add("invoices/doc-2");
      await expect(
        syncer(f).pushToAccounting(paymentId)
      ).resolves.toMatchObject({ status: "success", action: "deleted" });
    } finally {
      await f.cleanup();
    }
  }
);

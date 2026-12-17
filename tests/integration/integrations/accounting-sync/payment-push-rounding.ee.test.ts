// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

// A same-currency payment that pays its document in full applies the
// document's base balance, which can carry more decimals than the cash. The
// postings, the sync ledger and the drain are real; Xero's HTTP API is the one
// faked boundary. The push rule is tested by value in
// packages/ee/src/accounting/core/payment-syncer.test.ts.
//
// Worked example: lines of 30.00 and 20.8333 leave a base balance of 50.8333,
// shown as 50.83. A 50.83 payment applies 50.8333 and pushes its 50.83 cash.

import type { Database } from "@carbon/database";
import {
  claimPendingOperations,
  enqueueSyncOperation,
  getProviderIntegration,
  getSyncOperationsByIds,
  ProviderID,
  skipOperation,
  transitionOperation,
  upsertAccountMappings,
  type XeroProvider
} from "@carbon/ee/accounting";
import { buildIntegrationTopology } from "@carbon/ee/sync";
import { drainSyncOperations } from "@packages/jobs/src/inngest/functions/integrations/accounting-sync-operations";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  type Company,
  stampCutover,
  USER,
  unwrap,
  seedBatch
} from "@tests/helpers/company";
import { withoutTriggers } from "@tests/helpers/database";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { afterAll, beforeEach, vi } from "vitest";
import {
  postPayment,
  postPurchaseInvoice,
  postSalesInvoice
} from "~/modules/invoicing/invoicing.service";
import { invokePosting } from "~/modules/shared/shared.service";

type Json = Record<string, unknown>;
type Client = SupabaseClient<Database>;

/** Xero at the HTTP boundary: the bills and payments it stores, payments
 *  found again by their reference, and one bank account in its chart. */
const xero = {
  invoices: [] as Json[],
  payments: [] as Json[],
  handle(url: URL, init: RequestInit): Response {
    const method = init.method ?? "GET";
    const path = url.pathname.replace("/api.xro/2.0", "");
    if (method === "GET" && path === "/Accounts") {
      return Response.json({
        Accounts: [{ Code: "1000", Type: "BANK", Status: "ACTIVE" }]
      });
    }
    if (method === "GET" && path === "/Payments") {
      const where = url.searchParams.get("where");
      return Response.json({
        Payments: this.payments.filter(
          (payment) =>
            where === `Reference==${JSON.stringify(payment.Reference)}`
        )
      });
    }
    if (method === "POST" && path === "/Invoices") {
      const { Invoices } = JSON.parse(String(init.body)) as {
        Invoices: Json[];
      };
      const stored = Invoices.map((invoice) => ({
        ...invoice,
        InvoiceID: `xero-invoice-${this.invoices.length + 1}`
      }));
      this.invoices.push(...stored);
      return Response.json({ Invoices: stored });
    }
    if (method === "PUT" && path === "/Payments") {
      const [payment] = (JSON.parse(String(init.body)) as { Payments: Json[] })
        .Payments;
      const stored = {
        ...payment,
        PaymentID: `xero-payment-${this.payments.length + 1}`,
        Status: "AUTHORISED"
      };
      this.payments.push(stored);
      return Response.json({ Payments: [stored] });
    }
    throw new Error(`fake Xero: ${method} ${path}`);
  }
};

const realFetch = globalThis.fetch;
vi.stubGlobal(
  "fetch",
  async (input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    return url.host === "api.xero.com"
      ? xero.handle(url, init)
      : realFetch(input, init);
  }
);
afterAll(() => vi.unstubAllGlobals());
beforeEach(() => {
  xero.invoices = [];
  xero.payments = [];
});

/** The skip reason a payment with a rounding residual got before the fix. */
const OLD_SKIP_REASON = (paymentId: string) =>
  `Payment ${paymentId} has unsupported FX or non-cash principal — outbound FX payment push is not supported`;

/** Rounding and realized FX gain and loss accounts of their own: the payment
 *  posting books a residual there, and `createCompany` points the defaults at
 *  accounts a payment's rounding may not use. */
async function withResidualAccounts(f: Company) {
  const gain = `${f.prefix}-fx-gain`;
  const loss = `${f.prefix}-fx-loss`;
  const rounding = `${f.prefix}-rounding`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("account")
      .values(
        [
          { id: gain, name: "FX gain", class: "Revenue" as const },
          { id: loss, name: "FX loss", class: "Expense" as const },
          { id: rounding, name: "Rounding", class: "Expense" as const }
        ].map((account) => ({
          ...account,
          incomeBalance: "Income Statement" as const,
          companyGroupId: f.groupId,
          createdBy: USER
        }))
      )
      .execute();
    await trx
      .updateTable("accountDefault")
      .set({
        roundingAccount: rounding,
        realizedExchangeGainAccount: gain,
        realizedExchangeLossAccount: loss
      })
      .where("companyId", "=", f.companyId)
      .execute();
  });
}

/** A posted purchase invoice with one G/L Account line per supplier price. */
async function postedBill(
  f: Company,
  prices: number[],
  currency = { code: "USD", rate: 1 }
) {
  const invoiceId = `${f.prefix}-bill-${crypto.randomUUID()}`;
  await seedBatch(f, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: f.supplierId, companyId: f.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseInvoice")
      .values({
        id: invoiceId,
        invoiceId,
        supplierId: f.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: currency.code,
        exchangeRate: currency.rate,
        status: "Draft",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseInvoiceDelivery")
      .values({ id: invoiceId, companyId: f.companyId })
      .execute();
    await trx
      .insertInto("purchaseInvoiceLine")
      .values(
        prices.map((supplierUnitPrice) => ({
          invoiceId,
          invoiceLineType: "G/L Account" as const,
          accountId: f.account("supplies"),
          quantity: 1,
          supplierUnitPrice,
          exchangeRate: currency.rate,
          companyId: f.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-purchase-invoice",
      { type: "post", invoiceId },
      postPurchaseInvoice
    )
  );
  return invoiceId;
}

/** A posted sales invoice with one service line per price. */
async function postedInvoice(f: Company, prices: number[]) {
  const invoiceId = `${f.prefix}-invoice-${crypto.randomUUID()}`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("salesInvoice")
      .values({
        id: invoiceId,
        invoiceId,
        customerId: f.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceShipment")
      .values({
        id: invoiceId,
        shippingCost: 0,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceLine")
      .values(
        prices.map((unitPrice) => ({
          invoiceId,
          invoiceLineType: "Service" as const,
          itemId: f.serviceId,
          quantity: 1,
          unitPrice,
          exchangeRate: 1,
          unitOfMeasureCode: "EA",
          companyId: f.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-sales-invoice",
      { type: "post", invoiceId },
      postSalesInvoice
    )
  );
  return invoiceId;
}

/** A posted payment of `amount` against one document, for its whole cash. */
async function postedPayment(
  f: Company,
  target: { bill: string } | { invoice: string },
  amount: number,
  currency = { code: "USD", rate: 1 }
) {
  const paymentId = `${f.prefix}-payment-${crypto.randomUUID()}`;
  const payer =
    "invoice" in target
      ? { paymentType: "Receipt" as const, customerId: f.customerId }
      : { paymentType: "Disbursement" as const, supplierId: f.supplierId };
  const settles =
    "invoice" in target
      ? { targetSalesInvoiceId: target.invoice }
      : { targetPurchaseInvoiceId: target.bill };
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("payment")
      .values({
        id: paymentId,
        paymentId,
        ...payer,
        paymentDate: f.today,
        currencyCode: currency.code,
        totalAmount: amount,
        exchangeRate: currency.rate,
        bankAccount: f.account("bank"),
        status: "Draft",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("invoiceSettlement")
      .values({
        paymentId,
        ...settles,
        sourceAmount: amount,
        appliedAmount: amount,
        sourceExchangeRate: currency.rate,
        targetExchangeRate: currency.rate,
        appliedDate: f.today,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-payment",
      { type: "post", paymentId },
      postPayment
    )
  );
  return paymentId;
}

/** What the posting stored for the payment's one settlement. */
function settlementOf(f: Company, paymentId: string) {
  return f.db
    .selectFrom("invoiceSettlement")
    .select(["appliedAmount", "sourceAmount"])
    .where("paymentId", "=", paymentId)
    .where("companyId", "=", f.companyId)
    .executeTakeFirstOrThrow();
}

/** Connects Xero with payment sync on, the bank account mapped to code 1000
 *  and each of `accounts` to its code, and each record mapped to the Xero
 *  record of its entity type's name. */
async function connectXero(
  f: Company,
  client: Client,
  records: Array<{
    entityType: "bill" | "invoice" | "vendor";
    entityId: string;
  }>,
  accounts: Array<{ accountId: string; code: string }> = []
) {
  const metadata = {
    credentials: {
      type: "oauth2",
      accessToken: "fake-access",
      refreshToken: "fake-refresh",
      providerMetadata: { tenantId: "fake-tenant" }
    },
    syncConfig: {
      entities: {
        payment: { enabled: true, direction: "two-way", owner: "accounting" }
      }
    }
  };
  await withoutTriggers(f.db, async (trx) => {
    await trx
      .insertInto("companyIntegration")
      .values({
        id: "xero",
        companyId: f.companyId,
        active: true,
        metadata: JSON.stringify(metadata)
      })
      .execute();
    await trx
      .insertInto("externalIntegrationMapping")
      .values(
        records.map(({ entityType, entityId }) => ({
          entityType,
          entityId,
          integration: "xero",
          externalId: `xero-${entityType}`,
          companyId: f.companyId
        }))
      )
      .execute();
  });
  const mapped = await upsertAccountMappings(f.db, {
    companyId: f.companyId,
    integration: "xero",
    userId: USER,
    mappings: [{ accountId: f.account("bank"), code: "1000" }, ...accounts].map(
      ({ accountId, code }) => ({
        accountId,
        externalId: `xero-account-${code}`,
        externalCode: code,
        externalName: code
      })
    )
  });
  expect(mapped.error).toBeNull();
  const provider = getProviderIntegration(
    client,
    f.companyId,
    ProviderID.XERO,
    metadata as never
  ) as XeroProvider;
  return {
    enqueue: async (entityId: string, entityType = "payment") => {
      const enqueued = await enqueueSyncOperation(client, {
        companyId: f.companyId,
        integration: "xero",
        entityType,
        entityId,
        direction: "push-to-accounting",
        trigger: "posting",
        idempotencyKey: `${entityType}:${entityId}:${crypto.randomUUID()}`,
        createdBy: USER
      });
      if (!enqueued.data) throw new Error(enqueued.error ?? "enqueue skipped");
      return enqueued.data.id;
    },
    drain: () =>
      drainSyncOperations({
        client,
        database: f.db,
        companyId: f.companyId,
        integration: "xero",
        provider,
        integrationMetadata: metadata,
        topology: buildIntegrationTopology([], [])
      }),
    operation: async (id: string) => {
      const { data } = await getSyncOperationsByIds(client, {
        companyId: f.companyId,
        ids: [id]
      });
      return data[0];
    },
    mappings: () =>
      f.db
        .selectFrom("externalIntegrationMapping")
        .select(["entityId", "externalId", "metadata"])
        .where("companyId", "=", f.companyId)
        .where("integration", "=", "xero")
        .where("entityType", "=", "payment")
        .execute()
  };
}

test("a payment in full of a bill whose base balance has more decimals pushes its cash", async ({
  client,
  company
}) => {
  // The bill syncer replays the bill's Posted journal.
  await stampCutover(company);
  await withResidualAccounts(company);
  const billId = await postedBill(company, [30, 20.8333]);
  const sync = await connectXero(
    company,
    client,
    [{ entityType: "vendor", entityId: company.supplierId }],
    [{ accountId: company.account("supplies"), code: "400" }]
  );
  const billOperationId = await sync.enqueue(billId, "bill");
  await sync.drain();
  expect(await sync.operation(billOperationId)).toMatchObject({
    status: "Completed",
    externalId: "xero-invoice-1"
  });
  const paymentId = await postedPayment(company, { bill: billId }, 50.83);
  expect(await settlementOf(company, paymentId)).toEqual({
    appliedAmount: 50.8333,
    sourceAmount: 50.83
  });

  const operationId = await sync.enqueue(paymentId);
  await sync.drain();

  // Xero's copy of the bill totals the cash, so the payment pays it in full.
  expect(xero.invoices).toMatchObject([
    { InvoiceID: "xero-invoice-1", Type: "ACCPAY" }
  ]);
  const lines = xero.invoices[0]!.LineItems as Array<{ LineAmount: number }>;
  expect(lines.reduce((total, line) => total + line.LineAmount, 0)).toBe(50.83);
  expect(xero.payments).toEqual([
    {
      Invoice: { InvoiceID: "xero-invoice-1" },
      Account: { Code: "1000" },
      Amount: 50.83,
      Date: company.today,
      Reference: `Carbon payment ${paymentId}`,
      PaymentID: "xero-payment-1",
      Status: "AUTHORISED"
    }
  ]);
  expect(await sync.operation(operationId)).toMatchObject({
    status: "Completed",
    externalId: "xero-payment-1"
  });
  expect(await sync.mappings()).toEqual([
    {
      entityId: paymentId,
      externalId: "bill:xero-invoice-1:xero-payment-1",
      metadata: { origin: "carbon" }
    }
  ]);
});

test("a receipt in full of an invoice whose base balance has more decimals pushes its cash", async ({
  client,
  company
}) => {
  await withResidualAccounts(company);
  const invoiceId = await postedInvoice(company, [30, 20.8333]);
  const paymentId = await postedPayment(company, { invoice: invoiceId }, 50.83);
  expect(await settlementOf(company, paymentId)).toEqual({
    appliedAmount: 50.8333,
    sourceAmount: 50.83
  });

  const sync = await connectXero(company, client, [
    { entityType: "invoice", entityId: invoiceId }
  ]);
  const operationId = await sync.enqueue(paymentId);
  await sync.drain();

  expect(xero.payments).toMatchObject([
    { Invoice: { InvoiceID: "xero-invoice" }, Amount: 50.83 }
  ]);
  expect(await sync.operation(operationId)).toMatchObject({
    status: "Completed",
    externalId: "xero-payment-1"
  });
  expect(await sync.mappings()).toEqual([
    {
      entityId: paymentId,
      externalId: "xero-invoice:xero-payment-1",
      metadata: { origin: "carbon" }
    }
  ]);
});

test("a payment Skipped for its rounding residual before the fix pushes its cash on Retry", async ({
  client,
  company
}) => {
  await withResidualAccounts(company);
  const billId = await postedBill(company, [30, 20.8333]);
  const paymentId = await postedPayment(company, { bill: billId }, 50.83);
  const sync = await connectXero(company, client, [
    { entityType: "bill", entityId: billId }
  ]);
  const operationId = await sync.enqueue(paymentId);
  // The close an earlier drain gave this payment.
  const [claimed] = (
    await claimPendingOperations(client, {
      companyId: company.companyId,
      integration: "xero"
    })
  ).data;
  expect(claimed?.id).toBe(operationId);
  await skipOperation(client, {
    id: operationId,
    companyId: company.companyId,
    attemptCount: claimed!.attemptCount,
    reason: OLD_SKIP_REASON(paymentId)
  });
  expect(await sync.operation(operationId)).toMatchObject({
    status: "Skipped",
    errorMessage: OLD_SKIP_REASON(paymentId)
  });

  const retried = await transitionOperation(client, {
    id: operationId,
    companyId: company.companyId,
    to: "Pending",
    userId: USER
  });
  expect(retried.error).toBeNull();
  await sync.drain();

  expect(xero.payments).toMatchObject([
    { Invoice: { InvoiceID: "xero-bill" }, Amount: 50.83 }
  ]);
  expect(await sync.operation(operationId)).toMatchObject({
    status: "Completed",
    externalId: "xero-payment-1"
  });
  expect(await sync.mappings()).toMatchObject([
    { entityId: paymentId, externalId: "bill:xero-bill:xero-payment-1" }
  ]);
});

// The company's own USD has no decimals here, so the 0.1667 gap is less than
// one unit. Every other group's USD has 2 decimals, where it is 16.67 cents.
test("a payment's minor unit comes from the currency of its company's group", async ({
  client,
  company,
  otherCompany
}) => {
  await seedBatch(company, (trx) =>
    trx
      .updateTable("currency")
      .set({ decimalPlaces: 0 })
      .where("code", "=", "USD")
      .where("companyGroupId", "=", company.groupId)
      .execute()
  );
  const other = await otherCompany.db
    .selectFrom("currency")
    .select("decimalPlaces")
    .where("code", "=", "USD")
    .where("companyGroupId", "=", otherCompany.groupId)
    .executeTakeFirstOrThrow();
  expect(other.decimalPlaces).toBe(2);

  await withResidualAccounts(company);
  const billId = await postedBill(company, [30, 20.8333]);
  const paymentId = await postedPayment(company, { bill: billId }, 51);
  expect(await settlementOf(company, paymentId)).toEqual({
    appliedAmount: 50.8333,
    sourceAmount: 51
  });

  const sync = await connectXero(company, client, [
    { entityType: "bill", entityId: billId }
  ]);
  const operationId = await sync.enqueue(paymentId);
  await sync.drain();

  expect(xero.payments).toMatchObject([{ Amount: 51 }]);
  expect(await sync.operation(operationId)).toMatchObject({
    status: "Completed"
  });
});

test("a payment in a foreign currency is still parked as Skipped", async ({
  client,
  company
}) => {
  const euro = { code: "EUR", rate: 1.1 };
  await seedBatch(company, (trx) =>
    trx
      .insertInto("currency")
      .values({
        code: euro.code,
        decimalPlaces: 2,
        companyGroupId: company.groupId,
        createdBy: USER
      })
      .execute()
  );
  const billId = await postedBill(company, [55], euro);
  const paymentId = await postedPayment(company, { bill: billId }, 55, euro);

  const sync = await connectXero(company, client, [
    { entityType: "bill", entityId: billId }
  ]);
  const operationId = await sync.enqueue(paymentId);
  await sync.drain();

  expect(xero.payments).toEqual([]);
  expect(await sync.operation(operationId)).toMatchObject({
    status: "Skipped"
  });
  expect(await sync.mappings()).toEqual([]);
});

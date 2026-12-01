// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Payment requests through Ramp: the push of Ready requests, the bill Ramp
// sends back, and its payment. Ramp's API is the one fake; the post is the
// app's own. Spec: .ai/specs/2026-11-23-supplier-payment-requests.md

import type { Database } from "@carbon/database";
import {
  createPaymentRequest,
  type PaymentRequestTarget
} from "@carbon/database/payment-requests";
import {
  pushReadyPaymentRequests,
  type RampBill
} from "@carbon/ee/ramp.server";
import { seed, USER } from "@e2e/helpers/company";
import type { Db } from "@e2e/helpers/database";
import { createRamp, rampApi } from "@e2e/helpers/ramp";
import { expect, test } from "@e2e/helpers/test";
import {
  syncRampBillPayments,
  syncRampBills
} from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-bill";
import type { SupabaseClient } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, vi } from "vitest";

let api: ReturnType<typeof rampApi>;
beforeEach(() => {
  api = rampApi();
  vi.spyOn(globalThis, "fetch").mockImplementation(api.fetch);
});
afterEach(() => vi.restoreAllMocks());

/**
 * A Ramp company with an Open invoice of 1,000 USD and a released order of
 * 2,000 USD. Ramp already knows the supplier and the accounts the bills use.
 */
async function createPayable(db: Db, client: SupabaseClient<Database>) {
  const f = await createRamp(db, client);
  const { companyId, supplierId } = f;
  const ids = await seed(f, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ companyId, supplierId })
      .returning("id")
      .executeTakeFirstOrThrow();
    const invoice = await trx
      .insertInto("purchaseInvoice")
      .values({
        invoiceId: `PI-${f.prefix}`,
        status: "Open",
        supplierId,
        supplierReference: "INV-7731",
        currencyCode: "USD",
        exchangeRate: 1,
        dateIssued: "2026-10-26",
        dateDue: "2026-11-25",
        postingDate: "2026-10-26",
        supplierInteractionId: interaction.id,
        companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseInvoiceDelivery")
      .values({ id: invoice.id, companyId, supplierShippingCost: 0 })
      .execute();
    await trx
      .insertInto("purchaseInvoiceLine")
      .values({
        invoiceId: invoice.id,
        invoiceLineType: "G/L Account",
        accountId: f.expenseAccountId,
        description: "Parts",
        quantity: 1,
        supplierUnitPrice: 1000,
        exchangeRate: 1,
        companyId,
        createdBy: USER
      })
      .execute();
    const order = await trx
      .insertInto("purchaseOrder")
      .values({
        purchaseOrderId: `PO-${f.prefix}`,
        status: "To Receive",
        supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    // The order's total reads its delivery's shipping cost.
    await trx
      .insertInto("purchaseOrderDelivery")
      .values({ id: order.id, companyId, supplierShippingCost: 0 })
      .execute();
    await trx
      .insertInto("purchaseOrderLine")
      .values({
        purchaseOrderId: order.id,
        purchaseOrderLineType: "G/L Account",
        accountId: f.expenseAccountId,
        purchaseQuantity: 1,
        supplierUnitPrice: 2000,
        exchangeRate: 1,
        companyId,
        createdBy: USER
      })
      .execute();
    // Supplier prepayments post to an asset account of their own.
    const prepaymentAccount = `${f.prefix}-supplier-prepayments`;
    await trx
      .insertInto("account")
      .values({
        id: prepaymentAccount,
        name: "Supplier Prepayments",
        class: "Asset",
        incomeBalance: "Balance Sheet",
        companyGroupId: f.groupId,
        createdBy: USER
      })
      .execute();
    await trx
      .updateTable("accountDefault")
      .set({ supplierPrepaymentAccount: prepaymentAccount })
      .where("companyId", "=", companyId)
      .execute();
    return { invoiceId: invoice.id, orderId: order.id, prepaymentAccount };
  });
  await f.mapping.link("vendor", supplierId, "ramp", `vendor-${f.prefix}`);
  for (const account of [f.account("payables"), ids.prepaymentAccount]) {
    await f.mapping.link("account", account, "ramp", account);
  }
  const ctx = f.contextOn(f.db, {
    metadata: {
      ...f.contextOn(f.db).metadata,
      statementBankAccountId: f.account("bank")
    }
  });
  return {
    ...f,
    ...ids,
    ctx,
    push: () =>
      pushReadyPaymentRequests({
        db: f.db,
        ramp: f.ramp,
        companyId,
        userId: USER
      }),
    async request(target: PaymentRequestTarget, amount: number) {
      const { request } = await createPaymentRequest(f.db, {
        companyId,
        userId: USER,
        target,
        status: "Ready",
        amount,
        dueDate: "2026-12-15"
      });
      return request;
    },
    status: (id: string) =>
      f.db
        .selectFrom("paymentRequest")
        .select(["status", "paymentId"])
        .where("companyId", "=", companyId)
        .where("id", "=", id)
        .executeTakeFirstOrThrow(),
    /** The bill Ramp holds for a request, paid by ACH. */
    paidBill(requestId: string, minorAmount: number): RampBill {
      return {
        id: `bill-${requestId}`,
        remote_id: requestId,
        status: "PAID",
        invoice_number: "INV-7731-R1",
        currency_code: "USD",
        amount: { amount: minorAmount, currency_code: "USD" },
        vendor: { name: `${f.prefix} supplier` },
        payment: {
          id: `payment-${requestId}`,
          amount: { amount: minorAmount, currency_code: "USD" },
          payment_method: "ACH",
          payment_date: "2026-11-30"
        }
      } as RampBill;
    }
  };
}

const draftsCreated = () =>
  api.requests.filter(
    (r) => r.method === "POST" && r.path === "/developer/v1/bills/drafts"
  );

describe("pushing Ready requests", () => {
  test("sends one AP-coded draft per request, marks it Sent, and sends nothing twice", async ({
    db,
    client
  }) => {
    const f = await createPayable(db, client);
    const request = await f.request({ purchaseInvoiceId: f.invoiceId }, 200);

    expect(await f.push()).toMatchObject({ failed: [] });
    expect(draftsCreated().map((r) => r.body)).toEqual([
      expect.objectContaining({
        remote_id: request.id,
        invoice_number: "INV-7731-R1",
        due_at: "2026-12-15",
        line_items: [
          expect.objectContaining({
            amount: 200,
            accounting_field_selections: [
              expect.objectContaining({
                field_option_external_id: f.account("payables")
              })
            ]
          })
        ]
      })
    ]);
    expect((await f.status(request.id)).status).toBe("Sent");

    await f.push();
    expect(draftsCreated()).toHaveLength(1);
  });

  test("adopts the draft Ramp already holds instead of creating another", async ({
    db,
    client
  }) => {
    // A run created the draft and stopped before saving Sent.
    const f = await createPayable(db, client);
    const request = await f.request({ purchaseOrderId: f.orderId }, 500);
    api.drafts.push({ id: "draft-earlier", remote_id: request.id });

    await f.push();

    expect(draftsCreated()).toEqual([]);
    expect((await f.status(request.id)).status).toBe("Sent");
    expect(
      await f.mapping.getExternalId("paymentRequest", request.id, "ramp")
    ).toBe("draft-earlier");
  });

  test("holds a Ready request back while its invoice is not posted", async ({
    db,
    client
  }) => {
    const f = await createPayable(db, client);
    const request = await f.request({ purchaseInvoiceId: f.invoiceId }, 100);
    for (const status of ["Draft", "Voided"] as const) {
      await seed(f, (trx) =>
        trx
          .updateTable("purchaseInvoice")
          .set({ status })
          .where("id", "=", f.invoiceId)
          .execute()
      );
      await f.push();
    }
    expect(draftsCreated()).toEqual([]);
    expect((await f.status(request.id)).status).toBe("Ready");
  });
});

describe("what Ramp sends back", () => {
  test("confirms a request's bill without creating an invoice", async ({
    db,
    client
  }) => {
    const f = await createPayable(db, client);
    const request = await f.request({ purchaseInvoiceId: f.invoiceId }, 100);
    api.bills = [f.paidBill(request.id, 10000)];
    const invoicesBefore = await f.db
      .selectFrom("purchaseInvoice")
      .select("id")
      .where("companyId", "=", f.companyId)
      .execute();

    const result = await syncRampBills(f.ctx, f.ramp, undefined);

    expect(result).toMatchObject({ created: 0, reconfirmed: 1, failed: 0 });
    const invoicesAfter = await f.db
      .selectFrom("purchaseInvoice")
      .select("id")
      .where("companyId", "=", f.companyId)
      .execute();
    expect(invoicesAfter).toEqual(invoicesBefore);
  });

  test("applies the payment to the invoice once and marks the request Paid", async ({
    db,
    client
  }) => {
    const f = await createPayable(db, client);
    const request = await f.request({ purchaseInvoiceId: f.invoiceId }, 250);
    api.bills = [f.paidBill(request.id, 25000)];

    await syncRampBillPayments(f.ctx, f.ramp, undefined);
    await syncRampBillPayments(f.ctx, f.ramp, undefined);

    const paid = await f.status(request.id);
    expect(paid.status).toBe("Paid");
    const settlements = await f.db
      .selectFrom("invoiceSettlement")
      .select(["paymentId", "targetPurchaseInvoiceId", "sourceAmount"])
      .where("companyId", "=", f.companyId)
      .execute();
    expect(settlements).toEqual([
      {
        paymentId: paid.paymentId,
        targetPurchaseInvoiceId: f.invoiceId,
        sourceAmount: 250
      }
    ]);
    const invoice = await f.db
      .selectFrom("purchaseInvoices")
      .select("balance")
      .where("id", "=", f.invoiceId)
      .executeTakeFirstOrThrow();
    expect(Number(invoice.balance)).toBe(750);
  });

  test("records a deposit's payment as a prepayment on its order", async ({
    db,
    client
  }) => {
    const f = await createPayable(db, client);
    const request = await f.request({ purchaseOrderId: f.orderId }, 500);
    api.bills = [f.paidBill(request.id, 50000)];

    await syncRampBillPayments(f.ctx, f.ramp, undefined);

    const paid = await f.status(request.id);
    expect(paid.status).toBe("Paid");
    const payment = await f.db
      .selectFrom("payment")
      .select(["purchaseOrderId", "status", "paymentType", "totalAmount"])
      .where("id", "=", paid.paymentId!)
      .executeTakeFirstOrThrow();
    expect(payment).toEqual({
      purchaseOrderId: f.orderId,
      status: "Posted",
      paymentType: "Disbursement",
      totalAmount: 500
    });
  });

  test("records a payment Ramp made on a request cancelled after it was sent", async ({
    db,
    client
  }) => {
    const f = await createPayable(db, client);
    const request = await f.request({ purchaseInvoiceId: f.invoiceId }, 50);
    await f.db
      .updateTable("paymentRequest")
      .set({ status: "Cancelled" })
      .where("id", "=", request.id)
      .execute();
    api.bills = [f.paidBill(request.id, 5000)];

    await syncRampBillPayments(f.ctx, f.ramp, undefined);

    expect((await f.status(request.id)).status).toBe("Paid");
  });
});

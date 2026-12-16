// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Payment requests through Ramp: the push of Ready requests, the bill Ramp
// sends back, and its payment. Ramp's API is the one fake; the post is the
// app's own. Spec: .ai/specs/implemented/2026-11-23-supplier-payment-requests.md

import type { Database } from "@carbon/database";
import {
  createPaymentRequest,
  type PaymentRequestTarget,
  settlePaymentRequest,
  transitionPaymentRequest,
  updatePaymentRequest
} from "@carbon/database/payment-requests";
import {
  pushReadyPaymentRequests,
  type RampBill
} from "@carbon/ee/ramp.server";
import {
  syncRampBillPayments,
  syncRampBills
} from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-bill";
import { pushRampPaymentRequests } from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-payment-request";
import type { SupabaseClient } from "@supabase/supabase-js";
import { USER, seedBatch } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { createRamp, rampApi } from "@tests/helpers/ramp";
import { expect, test } from "@tests/helpers/test";
import { afterEach, beforeEach, describe, vi } from "vitest";
import { postPaymentTransaction } from "~/modules/invoicing/invoicing.service";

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
  const ids = await seedBatch(f, async (trx) => {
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
    push: (codingIdentityIntegrationId?: string) =>
      pushReadyPaymentRequests({
        db: f.db,
        ramp: f.ramp,
        companyId,
        userId: USER,
        codingIdentityIntegrationId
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
    /** A payment a person entered against the invoice, posted. Returns its id. */
    async pay(amount: number) {
      const paymentId = await seedBatch(f, async (trx) => {
        const payment = await trx
          .insertInto("payment")
          .values({
            paymentId: `PAY-${f.prefix}-hand`,
            paymentType: "Disbursement",
            status: "Draft",
            supplierId,
            paymentDate: f.today,
            postingDate: f.today,
            currencyCode: "USD",
            exchangeRate: 1,
            totalAmount: amount,
            bankAccount: f.account("bank"),
            companyId,
            createdBy: USER
          })
          .returning("id")
          .executeTakeFirstOrThrow();
        await trx
          .insertInto("invoiceSettlement")
          .values({
            paymentId: payment.id,
            targetPurchaseInvoiceId: ids.invoiceId,
            sourceAmount: amount,
            appliedAmount: amount,
            sourceExchangeRate: 1,
            targetExchangeRate: 1,
            appliedDate: f.today,
            companyId,
            createdBy: USER
          })
          .execute();
        return payment.id;
      });
      await postPaymentTransaction(f.db, {
        type: "post",
        paymentId,
        companyId,
        userId: USER,
        today: f.today
      });
      return paymentId;
    },
    /** The Sync Activity rows of the company's payment requests. */
    requestWarnings: () =>
      f.db
        .selectFrom("accountingSyncOperation")
        .select(["entityId", "status", "errorMessage"])
        .where("companyId", "=", companyId)
        .where("integration", "=", "ramp")
        .where("entityType", "=", "paymentRequest")
        .execute(),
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

type Payable = Awaited<ReturnType<typeof createPayable>>;

/** The Sync Activity rows for a company's Ramp confirms, by sync type. */
const confirmWarnings = (db: Db, companyId: string) =>
  db
    .selectFrom("accountingSyncOperation")
    .select(["entityId", "status", "errorCode"])
    .where("companyId", "=", companyId)
    .where("integration", "=", "ramp")
    .where("entityType", "=", "syncConfirm")
    .execute();

const draftsCreated = () =>
  api.requests.filter(
    (r) => r.method === "POST" && r.path === "/developer/v1/bills/drafts"
  );

/** Runs `change` while Ramp creates a draft, as a person working meanwhile. */
function whileCreatingDraft(change: () => Promise<unknown>) {
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (init?.method === "POST" && url.endsWith("/developer/v1/bills/drafts")) {
      await change();
    }
    return api.fetch(input, init);
  });
}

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

  test("codes the draft in the accounts and the account field of the system that holds Ramp's connection", async ({
    db,
    client
  }) => {
    const f = await createPayable(db, client);
    await f.mapping.link("account", f.account("payables"), "quickbooks", "33");
    api.accountFieldId = "QuickbooksCategory";
    await f.request({ purchaseInvoiceId: f.invoiceId }, 200);

    expect(await f.push("quickbooks")).toMatchObject({ failed: [] });

    expect(draftsCreated()[0]!.body).toMatchObject({
      line_items: [
        {
          accounting_field_selections: [
            {
              field_external_id: "QuickbooksCategory",
              field_option_external_id: "33"
            }
          ]
        }
      ]
    });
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
      await seedBatch(f, (trx) =>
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

  test("does not mark Sent a request edited while its draft was created", async ({
    db,
    client
  }) => {
    const f = await createPayable(db, client);
    const request = await f.request({ purchaseInvoiceId: f.invoiceId }, 200);
    whileCreatingDraft(() =>
      f.db.transaction().execute((tx) =>
        updatePaymentRequest(tx, {
          companyId: f.companyId,
          userId: USER,
          requestId: request.id,
          amount: 150,
          status: "Ready"
        })
      )
    );

    const first = await f.push();
    // The next run reads the request as edited; Ramp's draft still asks for 200.
    const second = await f.push();

    for (const result of [first, second]) {
      expect(result.sent).toEqual([]);
      expect(result.failed).toEqual([
        {
          id: request.id,
          message: expect.stringContaining(
            "for 200 USD due 2026-12-15, but the request now asks for 150"
          )
        }
      ]);
    }
    expect(draftsCreated()).toHaveLength(1);
    expect((await f.status(request.id)).status).toBe("Ready");
    expect(
      await f.mapping.getExternalId("paymentRequest", request.id, "ramp")
    ).toBe("draft-1");
  });

  test("reports the draft of a request cancelled while it was created", async ({
    db,
    client
  }) => {
    const f = await createPayable(db, client);
    const request = await f.request({ purchaseOrderId: f.orderId }, 500);
    whileCreatingDraft(() =>
      transitionPaymentRequest(f.db, {
        companyId: f.companyId,
        userId: USER,
        requestId: request.id,
        from: ["Ready"],
        to: "Cancelled"
      })
    );

    const result = await f.push();

    expect(result.sent).toEqual([]);
    expect(result.failed).toEqual([
      {
        id: request.id,
        message: expect.stringContaining("but the request is Cancelled")
      }
    ]);
    expect((await f.status(request.id)).status).toBe("Cancelled");
  });
});

describe("an invoice paid another way", () => {
  test("a payment entered by hand cancels the Ready request before it reaches Ramp", async ({
    db,
    client
  }) => {
    const f = await createPayable(db, client);
    const request = await f.request({ purchaseInvoiceId: f.invoiceId }, 1000);

    await f.pay(1000);
    await f.push();

    expect((await f.status(request.id)).status).toBe("Cancelled");
    expect(draftsCreated()).toEqual([]);
  });

  test("does not send a request for more than the invoice still owes", async ({
    db,
    client
  }) => {
    // The request outlived the payment: its amount was raised after the post.
    const f = await createPayable(db, client);
    const request = await f.request({ purchaseInvoiceId: f.invoiceId }, 400);
    await f.pay(700);
    await seedBatch(f, (trx) =>
      trx
        .updateTable("paymentRequest")
        .set({ amount: 400 })
        .where("id", "=", request.id)
        .execute()
    );

    const result = await f.push();

    expect(result.sent).toEqual([]);
    expect(result.failed).toEqual([
      {
        id: request.id,
        message:
          "The invoice no longer owes this request's amount. Cancel the request or lower its amount."
      }
    ]);
    expect(draftsCreated()).toEqual([]);
    expect((await f.status(request.id)).status).toBe("Ready");
  });

  for (const [outcome, resolve] of [
    [
      "paid",
      (f: Payable, requestId: string, paymentId: string) =>
        f.db.transaction().execute((tx) =>
          settlePaymentRequest(tx, {
            companyId: f.companyId,
            userId: USER,
            requestId,
            paymentId
          })
        )
    ],
    [
      "cancelled",
      (f: Payable, requestId: string, _paymentId: string) =>
        transitionPaymentRequest(f.db, {
          companyId: f.companyId,
          userId: USER,
          requestId,
          from: ["Sent"],
          to: "Cancelled"
        })
    ]
  ] as const) {
    test(`warns about a sent request whose invoice was paid another way, until it is ${outcome}`, async ({
      db,
      client
    }) => {
      const f = await createPayable(db, client);
      const request = await f.request({ purchaseInvoiceId: f.invoiceId }, 1000);
      await pushRampPaymentRequests(f.ctx, f.ramp);
      expect(await f.requestWarnings()).toEqual([]);

      // Ramp holds the draft, so the payment leaves the request Sent.
      const paymentId = await f.pay(1000);
      await pushRampPaymentRequests(f.ctx, f.ramp);
      await pushRampPaymentRequests(f.ctx, f.ramp);

      expect((await f.status(request.id)).status).toBe("Sent");
      expect(await f.requestWarnings()).toEqual([
        {
          entityId: request.id,
          status: "Warning",
          errorMessage:
            "Ramp holds a draft bill for an invoice that is already paid. Discard it in Ramp."
        }
      ]);

      await resolve(f, request.id, paymentId);
      await pushRampPaymentRequests(f.ctx, f.ramp);

      expect(await f.requestWarnings()).toEqual([]);
    });
  }

  test("a payment Ramp made for one request leaves the invoice's other requests", async ({
    db,
    client
  }) => {
    // The paid request is still open while its payment posts.
    const f = await createPayable(db, client);
    const paid = await f.request({ purchaseInvoiceId: f.invoiceId }, 400);
    const other = await f.request({ purchaseInvoiceId: f.invoiceId }, 600);
    api.bills = [f.paidBill(paid.id, 40000)];

    await syncRampBillPayments(f.ctx, f.ramp, undefined);

    expect((await f.status(paid.id)).status).toBe("Paid");
    expect((await f.status(other.id)).status).toBe("Ready");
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

  test("confirms a payment to Ramp by its bill, and confirms the rest when Ramp cannot find one", async ({
    db,
    client
  }) => {
    const f = await createPayable(db, client);
    const first = await f.request({ purchaseInvoiceId: f.invoiceId }, 100);
    const second = await f.request({ purchaseInvoiceId: f.invoiceId }, 200);
    api.bills = [f.paidBill(first.id, 10000), f.paidBill(second.id, 20000)];
    const stale = `bill-${first.id}`;
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      const body = url.endsWith("/developer/v1/accounting/syncs")
        ? (JSON.parse(String(init?.body)) as {
            successful_syncs?: { id: string }[];
          })
        : undefined;
      if (body?.successful_syncs?.some((item) => item.id === stale)) {
        await api.fetch(input, init);
        return Response.json(
          {
            error_v2: {
              error_code: "DEVELOPER_7002",
              message: `Cannot find the following sync objects: ['${stale}']`
            }
          },
          { status: 404 }
        );
      }
      return api.fetch(input, init);
    });

    const result = await syncRampBillPayments(f.ctx, f.ramp, undefined);

    expect(result.confirmError).toBeUndefined();
    const { paymentId } = await f.status(second.id);
    const payments = api
      .confirmations()
      .filter((body) => body.sync_type === "BILL_PAYMENT_SYNC");
    expect(payments.map((body) => body.successful_syncs)).toEqual([
      expect.arrayContaining([
        expect.objectContaining({ id: stale }),
        expect.objectContaining({ id: `bill-${second.id}` })
      ]),
      [
        expect.objectContaining({
          id: `bill-${second.id}`,
          reference_id: paymentId
        })
      ]
    ]);
    expect(await confirmWarnings(f.db, f.companyId)).toEqual([
      {
        entityId: "BILL_PAYMENT_SYNC",
        status: "Warning",
        errorCode: "RAMP_CONFIRM_PARTIAL"
      }
    ]);
  });

  test("shows a rejected confirm in Sync Activity until a confirm succeeds", async ({
    db,
    client
  }) => {
    const f = await createPayable(db, client);
    const request = await f.request({ purchaseInvoiceId: f.invoiceId }, 100);
    api.bills = [f.paidBill(request.id, 10000)];
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.endsWith("/developer/v1/accounting/syncs")) {
        return Response.json(
          {
            error_v2: { error_code: "DEVELOPER_7000", message: "Bad request" }
          },
          { status: 400 }
        );
      }
      return api.fetch(input, init);
    });

    const rejected = await syncRampBillPayments(f.ctx, f.ramp, undefined);

    expect(rejected.confirmError).toMatch(/Bad request/);
    expect(await confirmWarnings(f.db, f.companyId)).toEqual([
      {
        entityId: "BILL_PAYMENT_SYNC",
        status: "Warning",
        errorCode: "RAMP_CONFIRM_FAILED"
      }
    ]);

    vi.mocked(globalThis.fetch).mockImplementation(api.fetch);
    const confirmed = await syncRampBillPayments(f.ctx, f.ramp, undefined);

    expect(confirmed.confirmError).toBeUndefined();
    expect(await confirmWarnings(f.db, f.companyId)).toEqual([]);
  });

  test("shows a paid bill it cannot book in Sync Activity until its payment syncs", async ({
    db,
    client
  }) => {
    const f = await createPayable(db, client);
    const request = await f.request({ purchaseInvoiceId: f.invoiceId }, 100);
    const bill = f.paidBill(request.id, 10000);
    const warnings = async () =>
      (
        await f.db
          .selectFrom("accountingSyncOperation")
          .select(["entityId", "status"])
          .where("companyId", "=", f.companyId)
          .where("integration", "=", "ramp")
          .where("entityType", "=", "billPayment")
          .execute()
      ).map((row) => [row.entityId, row.status]);

    // Ramp says paid and sends no payment.
    api.bills = [{ ...bill, payment: undefined }];
    await syncRampBillPayments(f.ctx, f.ramp, undefined);
    expect(await warnings()).toEqual([[bill.id, "Warning"]]);

    // Paid from a bank account, with no statement bank account set.
    api.bills = [bill];
    const unbooked = await syncRampBillPayments(
      f.contextOn(f.db),
      f.ramp,
      undefined
    );
    expect(unbooked).toMatchObject({ created: 0, failed: 0 });
    expect(await warnings()).toEqual([[bill.id, "Warning"]]);
    expect((await f.status(request.id)).status).not.toBe("Paid");

    await syncRampBillPayments(f.ctx, f.ramp, undefined);
    expect((await f.status(request.id)).status).toBe("Paid");
    expect(await warnings()).toEqual([]);
  });

  test("reports a batch payment it cannot record against every bill it paid", async ({
    db,
    client
  }) => {
    const f = await createPayable(db, client);
    // Both requests pay one invoice, which a batch refuses.
    const first = await f.request({ purchaseInvoiceId: f.invoiceId }, 100);
    const second = await f.request({ purchaseInvoiceId: f.invoiceId }, 200);
    const batch = (bill: RampBill): RampBill => ({
      ...bill,
      payment: {
        ...bill.payment!,
        id: "payment-batch",
        amount: { amount: 30000, currency_code: "USD" }
      }
    });
    api.bills = [
      batch(f.paidBill(first.id, 10000)),
      batch(f.paidBill(second.id, 20000))
    ];

    const result = await syncRampBillPayments(f.ctx, f.ramp, undefined);

    expect(result).toMatchObject({ created: 0, failed: 1 });
    const [confirm] = api
      .confirmations()
      .filter((body) => body.sync_type === "BILL_PAYMENT_SYNC");
    expect(confirm?.failed_syncs?.map((item) => item.id).sort()).toEqual(
      [`bill-${first.id}`, `bill-${second.id}`].sort()
    );
  });

  test("returns the request to Planned when its payment is voided", async ({
    db,
    client
  }) => {
    const f = await createPayable(db, client);
    const request = await f.request({ purchaseInvoiceId: f.invoiceId }, 250);
    api.bills = [f.paidBill(request.id, 25000)];
    await syncRampBillPayments(f.ctx, f.ramp, undefined);
    const { paymentId } = await f.status(request.id);

    await postPaymentTransaction(f.db, {
      type: "void",
      paymentId: paymentId!,
      companyId: f.companyId,
      userId: USER,
      today: f.today
    });

    expect(await f.status(request.id)).toEqual({
      status: "Planned",
      paymentId: null
    });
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

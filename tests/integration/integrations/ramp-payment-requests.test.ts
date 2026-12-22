// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Payment requests through Ramp: the push of Ready requests, the bill Ramp
// sends back, and its payment. Ramp's API is the one fake; the post is the
// app's own.

import type { Database } from "@carbon/database";
import {
  createPaymentRequest,
  type PaymentRequestTarget,
  settlePaymentRequest,
  transitionPaymentRequest,
  updatePaymentRequest
} from "@carbon/database/payment-requests";
import {
  encodeRampDefaultCoding,
  pushReadyPaymentRequests,
  RAMP_GL_ACCOUNT_FIELD_ID,
  type RampBill
} from "@carbon/ee/ramp.server";
import {
  syncRampBillPayments,
  syncRampBills
} from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-bill";
import { pushRampPaymentRequests } from "@packages/jobs/src/inngest/functions/integrations/ramp-sync-payment-request";
import type { SupabaseClient } from "@supabase/supabase-js";
import { stampCutover, USER, seedBatch } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { handlesOf } from "@tests/helpers/handles";
import { createRamp, rampApi } from "@tests/helpers/ramp";
import { expect, test } from "@tests/helpers/test";
import { afterEach, beforeEach, describe, vi } from "vitest";
import {
  postPaymentTransaction,
  postPurchaseInvoice
} from "~/modules/invoicing/invoicing.service";
import { invokePosting } from "~/modules/shared/shared.service";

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
    /** Applies `amount` of a posted deposit to the invoice, posted. */
    async applyDeposit(invoiceId: string, depositId: string, amount: number) {
      const paymentId = await seedBatch(f, async (trx) => {
        const payment = await trx
          .insertInto("payment")
          .values({
            paymentId: `PAY-${f.prefix}-apply`,
            paymentType: "Disbursement",
            status: "Draft",
            supplierId,
            paymentDate: f.today,
            postingDate: f.today,
            currencyCode: "USD",
            exchangeRate: 1,
            totalAmount: 0,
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
            targetPurchaseInvoiceId: invoiceId,
            sourcePaymentId: depositId,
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

describe("a push-only install's bill coding", () => {
  // Another system books the payable from Ramp's bill alone, so a bill coded
  // to payables books payables on both sides there.
  const manufacturing = {
    field_external_id: "dept-field",
    field_option_external_id: "dept-manufacturing"
  };
  /** Carbon's accounting integration with the system holding Ramp's seat. */
  const SEAT_HOLDER = "rillet";

  /** The sync context of a push-only install with these stored settings. */
  const pushOnly = (f: Payable, settings: Record<string, string> = {}) =>
    f.contextOn(f.db, {
      metadata: {
        ...f.ctx.metadata,
        syncMode: "push-only",
        ...settings
      } as Payable["ctx"]["metadata"]
    });

  /** Each line Ramp was sent, as its amount and the option ids it selects. */
  const sentLines = () =>
    draftsCreated().flatMap((r) =>
      (
        r.body as {
          line_items: {
            amount: number;
            accounting_field_selections: {
              field_external_id: string;
              field_option_external_id: string;
            }[];
          }[];
        }
      ).line_items.map((line) => ({
        amount: line.amount,
        coding: line.accounting_field_selections
      }))
    );

  /**
   * An invoice of 1,000 posted through the real posting: 900 against the
   * received-not-invoiced account and 100 of supplies. `orderId`: the order
   * the 900 was bought on.
   */
  async function postedInvoice(
    f: Payable,
    { orderId }: { orderId?: string } = {}
  ) {
    await stampCutover(f);
    const invoiceId = `${f.prefix}-posted-invoice`;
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
          invoiceId: `PI-${f.prefix}-posted`,
          supplierId: f.supplierId,
          supplierReference: "INV-8800",
          supplierInteractionId: interaction.id,
          currencyCode: "USD",
          exchangeRate: 1,
          status: "Draft",
          dateIssued: f.today,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("purchaseInvoiceDelivery")
        .values({
          id: invoiceId,
          companyId: f.companyId,
          supplierShippingCost: 0
        })
        .execute();
      await trx
        .insertInto("purchaseInvoiceLine")
        .values(
          [
            [f.account("grni"), 900],
            [f.account("supplies"), 100]
          ].map(([accountId, price], index) => ({
            invoiceId,
            invoiceLineType: "G/L Account" as const,
            purchaseOrderId: index === 0 ? orderId : undefined,
            accountId: accountId as string,
            quantity: 1,
            supplierUnitPrice: price as number,
            exchangeRate: 1,
            companyId: f.companyId,
            createdBy: USER
          }))
        )
        .execute();
    });
    const posted = await invokePosting(
      handlesOf({
        db: f.db,
        companyId: f.companyId,
        userId: USER,
        companyGroupId: f.groupId
      }),
      "post-purchase-invoice",
      { type: "post", invoiceId },
      postPurchaseInvoice
    );
    expect(posted.error).toBeNull();
    return invoiceId;
  }

  /**
   * Maps the accounts to the system that holds Ramp's seat. Ramp shows that
   * system's options, so a line carries its id for the account.
   */
  async function mapToSeatHolder(f: Payable, accounts: string[]) {
    for (const account of accounts) {
      await f.mapping.link(
        "account",
        account,
        SEAT_HOLDER,
        `${SEAT_HOLDER}-${account}`
      );
    }
  }
  const seatHolderAccount = (id: string) => ({
    field_external_id: RAMP_GL_ACCOUNT_FIELD_ID,
    field_option_external_id: `${SEAT_HOLDER}-${id}`
  });

  /** The Ready request posting made for the invoice, now asking for `amount`. */
  async function askFor(f: Payable, invoiceId: string, amount: number) {
    const request = await f.db
      .selectFrom("paymentRequest")
      .select("id")
      .where("companyId", "=", f.companyId)
      .where("purchaseInvoiceId", "=", invoiceId)
      .executeTakeFirstOrThrow();
    await updatePaymentRequest(f.db, {
      companyId: f.companyId,
      userId: USER,
      requestId: request.id,
      amount,
      status: "Ready"
    });
    return request.id;
  }

  test("an install that stored no setting still codes the bill to payables", async ({
    db,
    client
  }) => {
    const f = await createPayable(db, client);
    await f.request({ purchaseInvoiceId: f.invoiceId }, 400);

    await pushRampPaymentRequests(pushOnly(f), f.ramp);

    expect(sentLines()).toEqual([
      {
        amount: 400,
        coding: [
          {
            field_external_id: RAMP_GL_ACCOUNT_FIELD_ID,
            field_option_external_id: f.account("payables")
          }
        ]
      }
    ]);
  });

  test("codes a request's bill from its invoice's posted journal, with the default on each line", async ({
    db,
    client
  }) => {
    const f = await createPayable(db, client);
    const invoiceId = await postedInvoice(f);
    await mapToSeatHolder(f, [f.account("grni"), f.account("supplies")]);
    const requestId = await askFor(f, invoiceId, 400);

    expect(
      await pushRampPaymentRequests(
        pushOnly(f, {
          codeBillsFromInvoice: "true",
          billDefaultCoding: encodeRampDefaultCoding(manufacturing)
        }),
        f.ramp,
        SEAT_HOLDER
      )
    ).toEqual({ sent: 1, failed: 0 });

    // 400 of a 1,000 invoice is 40% of each line: 360 and 40.
    expect(sentLines().toSorted((a, b) => b.amount - a.amount)).toEqual([
      {
        amount: 360,
        coding: [seatHolderAccount(f.account("grni")), manufacturing]
      },
      {
        amount: 40,
        coding: [seatHolderAccount(f.account("supplies")), manufacturing]
      }
    ]);
    expect((await f.status(requestId)).status).toBe("Sent");
  });

  // Without Carbon's integration with the seat holder, no line could be coded.
  test("sends nothing from the invoice for an install with no accounting integration", async ({
    db,
    client
  }) => {
    const f = await createPayable(db, client);
    const invoiceId = await postedInvoice(f);
    const requestId = await askFor(f, invoiceId, 400);

    expect(
      await pushRampPaymentRequests(
        pushOnly(f, { codeBillsFromInvoice: "true" }),
        f.ramp
      )
    ).toEqual({ sent: 0, failed: 1 });

    expect(draftsCreated()).toEqual([]);
    expect((await f.status(requestId)).status).toBe("Ready");
    const [warning] = await f.requestWarnings();
    expect(warning?.errorMessage).toContain(
      "needs Carbon connected to the accounting system that holds Ramp's connection"
    );
  });

  test("sends nothing for a request whose invoice has no posted journal to code it from", async ({
    db,
    client
  }) => {
    const f = await createPayable(db, client);
    const request = await f.request({ purchaseInvoiceId: f.invoiceId }, 400);

    expect(
      await pushRampPaymentRequests(
        pushOnly(f, { codeBillsFromInvoice: "true" }),
        f.ramp,
        SEAT_HOLDER
      )
    ).toEqual({ sent: 0, failed: 1 });

    expect(draftsCreated()).toEqual([]);
    expect((await f.status(request.id)).status).toBe("Ready");
    expect(await f.requestWarnings()).toEqual([
      expect.objectContaining({ entityId: request.id, status: "Warning" })
    ]);
  });

  test("sends a deposit's bill to prepayments, as before, with the setting on", async ({
    db,
    client
  }) => {
    const f = await createPayable(db, client);
    await f.request({ purchaseOrderId: f.orderId }, 100);

    expect(
      await pushRampPaymentRequests(
        pushOnly(f, { codeBillsFromInvoice: "true" }),
        f.ramp
      )
    ).toEqual({ sent: 1, failed: 0 });

    expect(sentLines()).toEqual([
      {
        amount: 100,
        coding: [
          {
            field_external_id: RAMP_GL_ACCOUNT_FIELD_ID,
            field_option_external_id: f.prepaymentAccount
          }
        ]
      }
    ]);
  });

  // A draft is never updated, so a line Ramp would leave uncoded could not be
  // put right after it is sent.
  test("sends nothing for a request whose invoice books to an account the seat holder lacks, and names it", async ({
    db,
    client
  }) => {
    const f = await createPayable(db, client);
    const invoiceId = await postedInvoice(f);
    await mapToSeatHolder(f, [f.account("grni")]);
    const requestId = await askFor(f, invoiceId, 400);

    expect(
      await pushRampPaymentRequests(
        pushOnly(f, { codeBillsFromInvoice: "true" }),
        f.ramp,
        SEAT_HOLDER
      )
    ).toEqual({ sent: 0, failed: 1 });

    expect(draftsCreated()).toEqual([]);
    expect((await f.status(requestId)).status).toBe("Ready");
    const [warning] = await f.requestWarnings();
    expect(warning?.errorMessage).toContain(
      "holds Ramp's connection for supplies. Map it on the Account Mapping tab"
    );
  });

  // The other system booked the deposit as a prepayment from its own Ramp
  // bill. The invoice's bills clear everything the invoice booked and release
  // the deposit, so neither account is left holding it.
  test("bills that pay an invoice after a deposit clear its lines and release the deposit", async ({
    db,
    client
  }) => {
    const f = await createPayable(db, client);
    // A deposit of 100 on the order, paid in Ramp.
    const depositRequest = await f.request({ purchaseOrderId: f.orderId }, 100);
    api.bills = [f.paidBill(depositRequest.id, 10000)];
    await syncRampBillPayments(f.ctx, f.ramp, undefined);
    const { paymentId: depositId } = await f.status(depositRequest.id);
    api.bills = [];

    const invoiceId = await postedInvoice(f, { orderId: f.orderId });
    await mapToSeatHolder(f, [
      f.account("grni"),
      f.account("supplies"),
      f.prepaymentAccount
    ]);
    await f.applyDeposit(invoiceId, depositId!, 100);
    // The 900 left, in two requests.
    await askFor(f, invoiceId, 450);
    await f.request({ purchaseInvoiceId: invoiceId }, 450);

    expect(
      await pushRampPaymentRequests(
        pushOnly(f, { codeBillsFromInvoice: "true" }),
        f.ramp,
        SEAT_HOLDER
      )
    ).toEqual({ sent: 2, failed: 0 });

    const bills = draftsCreated().map(
      (r) => (r.body as { line_items: { amount: number }[] }).line_items
    );
    expect(
      bills.map((lines) => lines.reduce((sum, l) => sum + l.amount, 0))
    ).toEqual([450, 450]);
    const booked = new Map<string, number>();
    for (const { amount, coding } of sentLines()) {
      const id = coding[0]!.field_option_external_id;
      booked.set(id, Math.round(((booked.get(id) ?? 0) + amount) * 100) / 100);
    }
    expect(Object.fromEntries(booked)).toEqual({
      [`${SEAT_HOLDER}-${f.account("grni")}`]: 900,
      [`${SEAT_HOLDER}-${f.account("supplies")}`]: 100,
      [`${SEAT_HOLDER}-${f.prepaymentAccount}`]: -100
    });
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

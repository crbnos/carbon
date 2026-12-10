// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Payment requests: what a request may hold against its invoice, and how it
// moves. Spec: .ai/specs/implemented/2026-11-23-supplier-payment-requests.md

import {
  createAutomaticPaymentRequest,
  createPaymentRequest,
  markPaymentRequestPlanned,
  markPaymentRequestReady,
  PAYMENT_REQUEST_MAPPING_ENTITY,
  PaymentRequestRefusal,
  releasePaymentRequestsOfPayment,
  updatePaymentRequest
} from "@carbon/database/payment-requests";
import { type Company, seed, USER } from "@tests/helpers/company";
import { backendPid, waitUntilBlocked } from "@tests/helpers/row-lock-race";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";

/** `company` with an Open invoice of 1,000 USD. */
async function invoiceOf(company: Company) {
  const { db, companyId, supplierId } = company;
  const invoiceId = await seed(company, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ companyId, supplierId })
      .returning("id")
      .executeTakeFirstOrThrow();
    const invoice = await trx
      .insertInto("purchaseInvoice")
      .values({
        invoiceId: `PI-${company.prefix}`,
        status: "Open",
        supplierId,
        currencyCode: "USD",
        exchangeRate: 1,
        dateDue: "2026-12-15",
        postingDate: "2026-11-01",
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
        accountId: company.account("supplies"),
        quantity: 1,
        supplierUnitPrice: 1000,
        exchangeRate: 1,
        companyId,
        createdBy: USER
      })
      .execute();
    return invoice.id;
  });
  const actor = { companyId, userId: USER };
  return {
    invoiceId,
    actor,
    add: (amount: number | null, status: "Planned" | "Ready" = "Planned") =>
      createPaymentRequest(db, {
        ...actor,
        target: { purchaseInvoiceId: invoiceId },
        status,
        amount,
        dueDate: amount === null ? null : "2026-12-15"
      }).then((result) => result.request),
    status: (id: string) =>
      db
        .selectFrom("paymentRequest")
        .select(["status", "amount", "dueDate", "description", "paymentId"])
        .where("id", "=", id)
        .executeTakeFirstOrThrow()
  };
}

const refused = (work: Promise<unknown>) =>
  expect(work).rejects.toBeInstanceOf(PaymentRequestRefusal);

describe("the open-balance guard", () => {
  test("refuses a request for more than the invoice still owes", async ({
    company
  }) => {
    const i = await invoiceOf(company);
    await i.add(600);
    // 1,000 open, 600 already requested.
    await refused(i.add(401));
    await i.add(400);
  });

  test("checks again when a request is marked Ready", async ({ company }) => {
    // A payment applied since planning lowers what the invoice owes.
    const i = await invoiceOf(company);
    const planned = await i.add(800);
    await i.add(200, "Ready");
    await company.db
      .updateTable("paymentRequest")
      .set({ amount: 900 })
      .where("id", "=", planned.id)
      .execute();
    await refused(
      markPaymentRequestReady(company.db, { ...i.actor, requestId: planned.id })
    );
    expect((await i.status(planned.id)).status).toBe("Planned");
  });

  test("asks for an amount and a due date before Ready", async ({
    company
  }) => {
    const i = await invoiceOf(company);
    const planned = await i.add(null);
    await refused(
      markPaymentRequestReady(company.db, { ...i.actor, requestId: planned.id })
    );
  });

  test("returns the first request to a retry with its key, though the first used the whole balance", async ({
    company,
    connect
  }) => {
    const i = await invoiceOf(company);
    const [first, retry, monitor] = await Promise.all([
      connect(),
      connect(),
      connect()
    ]);
    const [firstPid, retryPid] = await Promise.all([
      backendPid(first),
      backendPid(retry)
    ]);
    const input = {
      ...i.actor,
      target: { purchaseInvoiceId: i.invoiceId },
      status: "Ready" as const,
      amount: 1000,
      dueDate: "2026-12-15",
      idempotencyKey: `retry-${company.prefix}`
    };
    let release!: () => void;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    let created!: () => void;
    const isCreated = new Promise<void>((resolve) => {
      created = resolve;
    });
    // The first call creates the request and holds the invoice lock, uncommitted.
    const original = first.transaction().execute(async (trx) => {
      const result = await createPaymentRequest(trx, input);
      created();
      await released;
      return result;
    });
    void original.catch(() => undefined);
    let replay: ReturnType<typeof createPaymentRequest> | undefined;
    try {
      await isCreated;
      // The retry cannot see that request yet, so it waits on the lock.
      replay = retry
        .transaction()
        .execute((trx) => createPaymentRequest(trx, input));
      void replay.catch(() => undefined);
      await waitUntilBlocked(monitor, firstPid, retryPid);
      release();

      const [made, replayed] = await Promise.all([original, replay]);
      expect(replayed.replayed).toBe(true);
      expect(replayed.request.id).toBe(made.request.id);
      const requests = await company.db
        .selectFrom("paymentRequest")
        .select("id")
        .where("purchaseInvoiceId", "=", i.invoiceId)
        .execute();
      expect(requests).toHaveLength(1);
    } finally {
      release();
      await replay?.catch(() => undefined);
      await original.catch(() => undefined);
    }
  });
});

describe("changing a request", () => {
  test("keeps the fields an update leaves out, and clears those set to null", async ({
    company
  }) => {
    const i = await invoiceOf(company);
    const request = await i.add(300);

    await updatePaymentRequest(company.db, {
      ...i.actor,
      requestId: request.id,
      status: "Planned",
      description: "per vendor email"
    });
    expect(await i.status(request.id)).toMatchObject({
      amount: 300,
      description: "per vendor email"
    });

    await updatePaymentRequest(company.db, {
      ...i.actor,
      requestId: request.id,
      status: "Planned",
      dueDate: null
    });
    expect(await i.status(request.id)).toMatchObject({
      amount: 300,
      dueDate: null
    });
  });

  test("refuses to change a request whose bill Ramp already holds", async ({
    company
  }) => {
    const i = await invoiceOf(company);
    const request = await i.add(100, "Ready");
    await company.db
      .insertInto("externalIntegrationMapping")
      .values({
        entityType: PAYMENT_REQUEST_MAPPING_ENTITY,
        entityId: request.id,
        integration: "ramp",
        externalId: `draft-${request.id}`,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();

    await refused(
      markPaymentRequestPlanned(company.db, {
        ...i.actor,
        requestId: request.id
      })
    );
    await refused(
      updatePaymentRequest(company.db, {
        ...i.actor,
        requestId: request.id,
        status: "Ready",
        amount: 50
      })
    );
  });

  test("returns a paid request to Planned when its payment goes away", async ({
    company
  }) => {
    const i = await invoiceOf(company);
    const request = await i.add(100, "Ready");
    const paymentId = await seed(company, async (trx) => {
      const payment = await trx
        .insertInto("payment")
        .values({
          paymentId: `PAY-${company.prefix}`,
          paymentType: "Disbursement",
          status: "Posted",
          supplierId: company.supplierId,
          paymentDate: "2026-11-30",
          currencyCode: "USD",
          exchangeRate: 1,
          totalAmount: 100,
          bankAccount: company.account("bank"),
          companyId: company.companyId,
          createdBy: USER
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await trx
        .updateTable("paymentRequest")
        .set({ status: "Paid", paymentId: payment.id })
        .where("id", "=", request.id)
        .execute();
      return payment.id;
    });

    await releasePaymentRequestsOfPayment(company.db, {
      ...i.actor,
      paymentId
    });

    expect(await i.status(request.id)).toMatchObject({
      status: "Planned",
      paymentId: null,
      amount: 100
    });
  });
});

describe("the request a posting creates", () => {
  const rampOn = (company: Company) =>
    seed(company, (trx) =>
      trx
        .insertInto("companyIntegration")
        .values({
          id: "ramp",
          companyId: company.companyId,
          active: true,
          metadata: "{}"
        })
        .execute()
    );

  test("asks for the open balance when Ramp takes bills", async ({
    company
  }) => {
    const i = await invoiceOf(company);
    const args = {
      ...i.actor,
      invoiceId: i.invoiceId,
      dueDate: null,
      purchaseOrderIds: []
    };
    expect(await createAutomaticPaymentRequest(company.db, args)).toBeNull();

    await rampOn(company);
    const request = await createAutomaticPaymentRequest(company.db, args);
    expect(request).toMatchObject({
      status: "Ready",
      amount: 1000,
      isAutomatic: true
    });
  });

  test("leaves an invoice that came from Ramp alone", async ({ company }) => {
    const i = await invoiceOf(company);
    await rampOn(company);
    await company.db
      .insertInto("externalIntegrationMapping")
      .values({
        entityType: "bill",
        entityId: i.invoiceId,
        integration: "ramp",
        externalId: `ramp-bill-${company.prefix}`,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();

    expect(
      await createAutomaticPaymentRequest(company.db, {
        ...i.actor,
        invoiceId: i.invoiceId,
        dueDate: null,
        purchaseOrderIds: []
      })
    ).toBeNull();
  });
});

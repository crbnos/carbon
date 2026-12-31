// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A payment started from invoices settles each in full: its open balance in
// the invoice's currency, less any early-payment discount, and the same in
// base at the invoice's own rate.

import { seedBatch } from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import {
  createInvoicedCompany,
  type InvoicedCompany
} from "@tests/helpers/payment";
import {
  backendPid,
  waitUntilAnyBlockedBy
} from "@tests/helpers/row-lock-race";
import { operationContext } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import {
  createPayment,
  updatePayment
} from "~/modules/invoicing/invoicing.server";

type Client = Parameters<typeof operationContext>[1];

function draftReceipt(f: InvoicedCompany) {
  return {
    paymentType: "Receipt" as const,
    customerId: f.customerId,
    currencyCode: "EUR",
    totalAmount: 100,
    paymentDate: "2026-09-20",
    bankAccount: f.account("bank")
  };
}

/** A Draft euro receipt at `rate`, started from `invoiceIds`. */
async function payInvoices(
  f: InvoicedCompany,
  client: Client,
  invoiceIds: string[],
  {
    amount,
    rate,
    paymentDate = "2026-09-20"
  }: { amount: number; rate: number; paymentDate?: string }
) {
  const result = await createPayment(operationContext(f, client, "system"), {
    ...draftReceipt(f),
    paymentId: "PAY-1",
    exchangeRate: rate,
    totalAmount: amount,
    paymentDate,
    seedInvoiceIds: invoiceIds
  });
  expect(result).toBeOk({
    id: expect.any(String),
    paymentId: "PAY-1",
    warning: null
  });
  return {
    payment: await f.db
      .selectFrom("payment")
      .select(["status", "currencyCode", "customerId", "paymentDate"])
      .where("companyId", "=", f.companyId)
      .execute(),
    applications: await applicationsOf(f)
  };
}

async function applicationsOf(f: InvoicedCompany) {
  const rows = await f.db
    .selectFrom("invoiceSettlement")
    .select([
      "targetSalesInvoiceId",
      "sourceAmount",
      "appliedAmount",
      "discountAmount",
      "writeOffAmount",
      "sourceExchangeRate",
      "targetExchangeRate",
      "fxGainLossAmount"
    ])
    .where("companyId", "=", f.companyId)
    .execute();
  return rows.map(({ targetSalesInvoiceId, ...amounts }) => ({
    invoiceId: targetSalesInvoiceId,
    ...amounts,
    sourceAmount: Number(amounts.sourceAmount)
  }));
}

/** An invoice of 1,000 EUR at 1, unless `invoice` says otherwise, on a term
 *  that takes a percent off when paid within its discount days. */
async function discountedInvoice(
  db: Db,
  {
    invoice = { amount: 1000, rate: 1 },
    dateIssued,
    calculationMethod = "Net",
    daysDiscount,
    discountPercentage
  }: {
    invoice?: { amount: number; rate: number };
    dateIssued: string;
    calculationMethod?: "Net" | "End of Month" | "Day of Month";
    daysDiscount: number;
    discountPercentage: number;
  }
) {
  const f = await createInvoicedCompany(db);
  const invoiceId = await f.invoice(invoice);
  const paymentTermId = `${f.companyId}-term`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("paymentTerm")
      .values({
        id: paymentTermId,
        name: "Discount",
        daysDue: 30,
        daysDiscount,
        discountPercentage,
        calculationMethod,
        companyId: f.companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .updateTable("salesInvoice")
      .set({ dateIssued, paymentTermId })
      .where("id", "=", invoiceId)
      .execute();
  });
  return { f, invoiceId };
}

test("a draft keeps its check when details are omitted and clears the number when switched to a wire", async ({
  db,
  client
}) => {
  const f = await createInvoicedCompany(db);
  const ctx = operationContext(f, client, "system");
  const draft = draftReceipt(f);
  const created = await createPayment(ctx, {
    ...draft,
    paymentId: "PAY-1",
    exchangeRate: 0.8,
    paymentMethod: "Check",
    checkNumber: "004012",
    seedInvoiceIds: []
  });
  expect(created).toBeOk();
  const { id } = created.unwrap();
  const saved = () =>
    db
      .selectFrom("payment")
      .select(["paymentMethod", "checkNumber", "exchangeRate"])
      .where("companyId", "=", f.companyId)
      .where("id", "=", id)
      .executeTakeFirstOrThrow();

  expect(
    await updatePayment(ctx, {
      ...draft,
      id,
      paymentMethod: "Wire",
      checkNumber: "004012"
    })
  ).toBeRefused({ category: "validation" });
  expect(await updatePayment(ctx, { ...draft, id, memo: "Deposit" })).toBeOk();
  expect(await saved()).toEqual({
    paymentMethod: "Check",
    checkNumber: "004012",
    exchangeRate: 0.8
  });
  expect(
    await updatePayment(ctx, {
      ...draft,
      id,
      paymentMethod: "Wire",
      // A blank exchange rate field submits an explicit undefined.
      exchangeRate: undefined
    })
  ).toBeOk();
  expect(await saved()).toEqual({
    paymentMethod: "Wire",
    checkNumber: null,
    exchangeRate: 0.8
  });
});

test("changing currency resets a draft's base rate and requires a new foreign rate", async ({
  db,
  client
}) => {
  const f = await createInvoicedCompany(db);
  const ctx = operationContext(f, client, "system");
  const id = await f.payment({ noApplication: true });
  const draft = { ...draftReceipt(f), id };
  const saved = () =>
    db
      .selectFrom("payment")
      .select(["currencyCode", "exchangeRate"])
      .where("companyId", "=", f.companyId)
      .where("id", "=", id)
      .executeTakeFirstOrThrow();
  expect(await updatePayment(ctx, { ...draft, currencyCode: "USD" })).toBeOk();
  expect(await saved()).toEqual({ currencyCode: "USD", exchangeRate: 1 });
  expect(await updatePayment(ctx, draft)).toBeRefused({
    _tag: "PaymentExchangeRateRequired",
    category: "validation"
  });
  expect(await saved()).toEqual({ currencyCode: "USD", exchangeRate: 1 });
  expect(await updatePayment(ctx, { ...draft, exchangeRate: 0.9 })).toBeOk();
  expect(await saved()).toEqual({ currencyCode: "EUR", exchangeRate: 0.9 });
  expect(
    await updatePayment(ctx, {
      ...draft,
      currencyCode: "USD",
      exchangeRate: 0.9
    })
  ).toBeOk();
  expect(await saved()).toEqual({ currencyCode: "USD", exchangeRate: 1 });
});

test("a concurrent currency change cannot lend its rate to a stale draft edit", async ({
  db,
  client,
  connect
}) => {
  const f = await createInvoicedCompany(db);
  const ctx = operationContext(f, client, "system");
  const id = await f.payment({ noApplication: true });
  const holder = await connect();
  const { edit } = await holder.transaction().execute(async (trx) => {
    // The second writer reads EUR, then waits until USD commits.
    await trx
      .updateTable("payment")
      .set({ currencyCode: "USD", exchangeRate: 1 })
      .where("companyId", "=", f.companyId)
      .where("id", "=", id)
      .where("status", "=", "Draft")
      .returning("id")
      .executeTakeFirstOrThrow();
    let settled = false;
    const edit = updatePayment(ctx, { ...draftReceipt(f), id }).finally(() => {
      settled = true;
    });
    await waitUntilAnyBlockedBy(db, await backendPid(trx), () => settled);
    return { edit };
  });
  expect(await edit).toBeRefused({ category: "conflict" });
  expect(
    await db
      .selectFrom("payment")
      .select(["currencyCode", "exchangeRate"])
      .where("companyId", "=", f.companyId)
      .where("id", "=", id)
      .executeTakeFirstOrThrow()
  ).toEqual({ currencyCode: "USD", exchangeRate: 1 });
});

test("a draft cannot change to a currency outside its company's configuration", async ({
  db,
  client
}) => {
  const f = await createInvoicedCompany(db);
  const id = await f.payment({ noApplication: true });
  const result = await updatePayment(operationContext(f, client, "system"), {
    ...draftReceipt(f),
    id,
    currencyCode: "GBP"
  });
  expect(result).toBeRefused({ category: "rule" });
  expect(
    await db
      .selectFrom("payment")
      .select(["currencyCode", "exchangeRate"])
      .where("companyId", "=", f.companyId)
      .where("id", "=", id)
      .executeTakeFirstOrThrow()
  ).toEqual({ currencyCode: "EUR", exchangeRate: 1.1 });
});

test("a draft can keep its deposit on a closed order but cannot add a new one", async ({
  db,
  client
}) => {
  const f = await createInvoicedCompany(db);
  const ctx = operationContext(f, client, "system");
  const salesOrderId = crypto.randomUUID();
  await seedBatch(f, (trx) =>
    trx
      .insertInto("salesOrder")
      .values({
        id: salesOrderId,
        salesOrderId: "SO-1",
        status: "Draft",
        customerId: f.customerId,
        companyId: f.companyId,
        currencyCode: "EUR",
        createdBy: "system"
      })
      .execute()
  );
  const deposit = { ...draftReceipt(f), salesOrderId };
  const created = await createPayment(ctx, {
    ...deposit,
    paymentId: "PAY-1",
    exchangeRate: 1.1,
    seedInvoiceIds: []
  });
  expect(created).toBeOk();
  const { id } = created.unwrap();
  await seedBatch(f, (trx) =>
    trx
      .updateTable("salesOrder")
      .set({ status: "Closed" })
      .where("companyId", "=", f.companyId)
      .where("id", "=", salesOrderId)
      .execute()
  );
  expect(await updatePayment(ctx, { ...deposit, id, memo: "Edited" })).toBeOk();
  const other = await f.payment({ noApplication: true });
  const second = { ...deposit, id: other };
  expect(await updatePayment(ctx, second)).toBeRefused({
    category: "validation"
  });
  // A refund can refer to the order, but cannot become a new deposit.
  expect(
    await updatePayment(ctx, { ...second, paymentType: "Disbursement" })
  ).toBeOk();
  expect(await updatePayment(ctx, second)).toBeRefused({
    category: "validation"
  });
});

test("a payment started from an invoice settles its open balance at the invoice's rate", async ({
  db,
  client
}) => {
  const f = await createInvoicedCompany(db);
  const invoiceId = await f.invoice({ amount: 151, rate: 0.8 });

  expect(
    await payInvoices(f, client, [invoiceId], { amount: 120.8, rate: 0.8 })
  ).toEqual({
    payment: [
      {
        status: "Draft",
        currencyCode: "EUR",
        customerId: f.customerId,
        paymentDate: "2026-09-20"
      }
    ],
    applications: [
      {
        invoiceId,
        // 151 of base at 0.8 EUR a dollar.
        sourceAmount: 120.8,
        appliedAmount: 151,
        discountAmount: 0,
        writeOffAmount: 0,
        sourceExchangeRate: 0.8,
        targetExchangeRate: 0.8,
        fxGainLossAmount: 0
      }
    ]
  });
});

test("another customer's invoice, and one in another currency, are left out", async ({
  db,
  client
}) => {
  const f = await createInvoicedCompany(db);
  const other = await createInvoicedCompany(db);
  const invoiceId = await f.invoice({ amount: 151, rate: 0.8 });
  const anotherCustomers = await f.invoice();
  const inDollars = await f.invoice();
  await seedBatch(f, async (trx) => {
    const customerId = `${f.companyId}-customer-2`;
    await trx
      .insertInto("customer")
      .values({
        id: customerId,
        readableId: "SECOND",
        name: "Second customer",
        companyId: f.companyId
      })
      .execute();
    await trx
      .updateTable("salesInvoice")
      .set({ customerId, invoiceCustomerId: customerId })
      .where("id", "=", anotherCustomers)
      .execute();
    await trx
      .updateTable("salesInvoice")
      .set({ currencyCode: "USD", exchangeRate: 1 })
      .where("id", "=", inDollars)
      .execute();
  });

  const { applications } = await payInvoices(
    f,
    client,
    [invoiceId, anotherCustomers, inDollars, other.invoiceId],
    { amount: 120.8, rate: 0.8 }
  );

  expect(applications.map((application) => application.invoiceId)).toEqual([
    invoiceId
  ]);
});

describe("an early-payment discount", () => {
  test("is taken in the invoice's currency and in base at its rate", async ({
    db,
    client
  }) => {
    const { f, invoiceId } = await discountedInvoice(db, {
      invoice: { amount: 150, rate: 0.8 },
      dateIssued: "2026-09-10",
      daysDiscount: 10,
      discountPercentage: 2
    });

    const { applications } = await payInvoices(f, client, [invoiceId], {
      amount: 117.6,
      rate: 0.8
    });

    // 2% of 120 EUR is 2.40 EUR, or 3 of base.
    expect(applications).toEqual([
      {
        invoiceId,
        sourceAmount: 117.6,
        appliedAmount: 147,
        discountAmount: 3,
        writeOffAmount: 0,
        sourceExchangeRate: 0.8,
        targetExchangeRate: 0.8,
        fxGainLossAmount: 0
      }
    ]);
  });

  const TAKEN = { applied: 990, discount: 10 };
  const LOST = { applied: 1000, discount: 0 };
  const net = { daysDiscount: 10 };
  const none = { daysDiscount: 10, discountPercentage: 0 };
  const endOfMonth = {
    calculationMethod: "End of Month",
    daysDiscount: 10
  } as const;
  const dayOfMonth = {
    calculationMethod: "Day of Month",
    daysDiscount: 15
  } as const;

  // 1% of 1,000 on: the term, the invoice's issue date, the payment's date.
  test.for([
    ["is taken on the last day of its window", net, "09-10", "09-20", TAKEN],
    ["is lost the day after its window", net, "09-10", "09-21", LOST],
    ["is nothing at 0%", none, "09-10", "09-20", LOST],
    [
      "is taken 10 days after the issue month",
      endOfMonth,
      "09-10",
      "10-10",
      TAKEN
    ],
    [
      "is lost 11 days after the issue month",
      endOfMonth,
      "09-10",
      "10-11",
      LOST
    ],
    [
      "is taken on its day of the issue month",
      dayOfMonth,
      "09-10",
      "09-15",
      TAKEN
    ],
    [
      "is lost after its day of the issue month",
      dayOfMonth,
      "09-10",
      "09-16",
      LOST
    ],
    [
      "is taken on its day of the next month",
      dayOfMonth,
      "09-20",
      "10-15",
      TAKEN
    ],
    [
      "is lost after its day of the next month",
      dayOfMonth,
      "09-20",
      "10-16",
      LOST
    ]
  ] as const)(
    "%s",
    async ([, term, issued, paid, expected], { db, client }) => {
      const { f, invoiceId } = await discountedInvoice(db, {
        discountPercentage: 1,
        dateIssued: `2026-${issued}`,
        ...term
      });

      const { applications } = await payInvoices(f, client, [invoiceId], {
        amount: 1000,
        rate: 1,
        paymentDate: `2026-${paid}`
      });

      expect(
        applications.map((application) => ({
          applied: application.appliedAmount,
          discount: application.discountAmount
        }))
      ).toEqual([expected]);
    }
  );
});

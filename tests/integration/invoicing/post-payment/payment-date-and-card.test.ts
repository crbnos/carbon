// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { seedBatch } from "@tests/helpers/company";
import { createInvoicedCompany } from "@tests/helpers/payment";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  deletePayment,
  postPaymentTransaction
} from "~/modules/invoicing/invoicing.service";

// The fixture's payment is dated 2026-09-01 and posted on 2026-09-07.
test("a payment posts on its payment date", async ({ db }) => {
  const company = await createInvoicedCompany(db);
  const paymentId = await company.payment();
  const { journalId } = await postPaymentTransaction(db, {
    ...company.args,
    paymentId
  });
  const journal = await db
    .selectFrom("journal")
    .select(sql<string>`"postingDate"::text`.as("postingDate"))
    .where("id", "=", journalId!)
    .executeTakeFirstOrThrow();
  expect(journal.postingDate).toEqual("2026-09-01");
  const payment = await db
    .selectFrom("payment")
    .select("postingDate")
    .where("id", "=", paymentId)
    .executeTakeFirstOrThrow();
  expect(payment.postingDate).toEqual("2026-09-01");
  const settlement = await db
    .selectFrom("invoiceSettlement")
    .select("appliedDate")
    .where("paymentId", "=", paymentId)
    .executeTakeFirstOrThrow();
  expect(settlement.appliedDate).toEqual("2026-09-01");
});

for (const closeStatus of ["Closed", "Locked"] as const) {
  test(`a payment dated in a ${closeStatus.toLowerCase()} period is refused by the period's name`, async ({
    db
  }) => {
    const company = await createInvoicedCompany(db);
    await db
      .updateTable("accountingPeriod")
      .set({ closeStatus })
      .where("companyId", "=", company.companyId)
      .execute();
    const paymentId = await company.payment();
    await expect(
      postPaymentTransaction(db, { ...company.args, paymentId })
    ).rejects.toThrow(
      new RegExp(`September 2026.*${closeStatus.toLowerCase()}`)
    );
    const payment = await db
      .selectFrom("payment")
      .select(["status", "journalId"])
      .where("id", "=", paymentId)
      .executeTakeFirstOrThrow();
    expect(payment).toEqual({ status: "Draft", journalId: null });
  });
}

test("a payment dated before the accounting cutover is refused", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  await db
    .updateTable("companySettings")
    .set({ accountingCutoverDate: "2026-09-05" })
    .where("id", "=", company.companyId)
    .execute();
  const paymentId = await company.payment();
  await expect(
    postPaymentTransaction(db, { ...company.args, paymentId })
  ).rejects.toThrow("is before your accounting cutover on 2026-09-05");
});

/** A Credit Card account, and an on-account supplier payment paid from it. */
async function cardPayment(
  f: Awaited<ReturnType<typeof createInvoicedCompany>>,
  party: "supplier" | "customer"
) {
  const card = f.account("card");
  const supplierId = `${f.companyId}-supplier`;
  const paymentId = `${f.companyId}-card-payment`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("account")
      .values({
        id: card,
        name: "card",
        class: "Liability",
        accountType: "Credit Card",
        incomeBalance: "Balance Sheet",
        companyGroupId: f.groupId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("supplier")
      .values({ id: supplierId, name: supplierId, companyId: f.companyId })
      .execute();
    await trx
      .insertInto("payment")
      .values({
        id: paymentId,
        paymentId,
        paymentType: party === "supplier" ? "Disbursement" : "Receipt",
        supplierId: party === "supplier" ? supplierId : null,
        customerId: party === "customer" ? f.customerId : null,
        paymentDate: "2026-09-01",
        currencyCode: "USD",
        totalAmount: 100,
        exchangeRate: 1,
        bankAccount: card,
        companyId: f.companyId,
        createdBy: "system"
      })
      .execute();
  });
  return { card, paymentId };
}

test("a supplier payment by credit card credits the card liability", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const { card, paymentId } = await cardPayment(company, "supplier");
  const { journalId } = await postPaymentTransaction(db, {
    ...company.args,
    paymentId
  });
  const lines = await db
    .selectFrom("journalLine")
    .select(["accountId", "amount"])
    .where("journalId", "=", journalId!)
    .execute();
  // Natural-signed: a credit to a liability is positive, a debit negative.
  expect(lines.find((line) => line.accountId === card)?.amount).toEqual(100);
  expect(
    lines.find((line) => line.accountId === company.account("employee-payable"))
      ?.amount
  ).toEqual(-100);
});

test("a customer receipt cannot use a credit card", async ({ db }) => {
  const company = await createInvoicedCompany(db);
  const { paymentId } = await cardPayment(company, "customer");
  await expect(
    postPaymentTransaction(db, { ...company.args, paymentId })
  ).rejects.toThrow(
    "Pay from an active Asset account, such as a bank or cash account"
  );
});

test("a supplier payment cannot use a liability that is not a credit card", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const { card, paymentId } = await cardPayment(company, "supplier");
  await db
    .updateTable("account")
    .set({ accountType: "Other Current Liability" })
    .where("id", "=", card)
    .execute();
  await expect(
    postPaymentTransaction(db, { ...company.args, paymentId })
  ).rejects.toThrow("or a Credit Card account");
});

test("a payment cannot settle an invoice posted after its payment date", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  await db
    .updateTable("salesInvoice")
    .set({ postingDate: "2026-09-05" })
    .where("id", "=", company.invoiceId)
    .execute();
  const paymentId = await company.payment();
  await expect(
    postPaymentTransaction(db, { ...company.args, paymentId })
  ).rejects.toThrow(
    "A document this payment settles posted on 2026-09-05, after the payment date 2026-09-01. Date the payment on or after 2026-09-05."
  );
});

test("credit posted after the payment date cannot fund it", async ({ db }) => {
  const company = await createInvoicedCompany(db);
  // On-account credit posted on 2026-09-10.
  const sourceId = await company.payment({ noApplication: true, rate: 1 });
  await db
    .updateTable("payment")
    .set({ paymentDate: "2026-09-10" })
    .where("id", "=", sourceId)
    .execute();
  await postPaymentTransaction(db, { ...company.args, paymentId: sourceId });
  // A zero-cash payment dated 2026-09-01 can draw on no earlier credit.
  const paymentId = await company.payment({ amount: 0, rate: 1.5 });
  await expect(
    postPaymentTransaction(db, { ...company.args, paymentId })
  ).rejects.toThrow();
  const settlement = await db
    .selectFrom("invoiceSettlement")
    .select("sourcePaymentId")
    .where("paymentId", "=", paymentId)
    .executeTakeFirstOrThrow();
  expect(settlement.sourcePaymentId).toBeNull();
});

test("credit a later void released cannot fund a payment dated before the void", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const sourceId = await company.payment({ noApplication: true, rate: 1 });
  await postPaymentTransaction(db, { ...company.args, paymentId: sourceId });
  // Spends the credit on the invoice on 2026-09-01, then is voided on
  // 2026-09-07, which releases it.
  const spender = await company.payment({ amount: 0, rate: 1.5 });
  await postPaymentTransaction(db, { ...company.args, paymentId: spender });
  await postPaymentTransaction(db, {
    ...company.args,
    type: "void",
    paymentId: spender
  });

  const early = await company.payment({ amount: 0, rate: 1.5 });
  await expect(
    postPaymentTransaction(db, { ...company.args, paymentId: early })
  ).rejects.toThrow(/2026-09-07.*2026-09-01/);

  const onTime = await company.payment({
    amount: 0,
    rate: 1.5,
    paymentDate: "2026-09-07"
  });
  await expect(
    postPaymentTransaction(db, { ...company.args, paymentId: onTime })
  ).resolves.toMatchObject({ journalId: expect.any(String) });
});

test("deleting a Draft payment releases its integration mappings", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const paymentId = await company.payment();
  const mappings = [
    ["payment", paymentId, "remote-payment"],
    ["payment", `${paymentId}:settlement`, "remote-settlement"],
    ["cardBillPayment", `${paymentId}:tx-a`, "tx-a"],
    // Another payment's claim stays.
    ["cardBillPayment", `${paymentId}x:tx-b`, "tx-b"]
  ];
  await db
    .insertInto("externalIntegrationMapping")
    .values(
      mappings.map(([entityType, entityId, externalId]) => ({
        entityType: entityType!,
        entityId: entityId!,
        integration: "ramp",
        externalId: externalId!,
        companyId: company.companyId
      }))
    )
    .execute();

  const removed = await deletePayment(db, paymentId, company.companyId);

  expect(removed.error).toBeNull();
  const left = await db
    .selectFrom("externalIntegrationMapping")
    .select("externalId")
    .where("companyId", "=", company.companyId)
    .execute();
  expect(left).toEqual([{ externalId: "tx-b" }]);
  // A Posted payment is never deleted, and keeps its mappings.
  const postedId = await company.payment();
  await postPaymentTransaction(db, { ...company.args, paymentId: postedId });
  expect(
    (await deletePayment(db, postedId, company.companyId)).error
  ).toMatchObject({ code: "CARBON_NOT_APPLIED" });
});

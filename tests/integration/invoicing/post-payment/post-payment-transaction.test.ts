// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { seedBatch } from "@tests/helpers/company";
import { createInvoicedCompany } from "@tests/helpers/payment";
import { expect, test } from "@tests/helpers/test";
import { postPaymentTransaction } from "~/modules/invoicing/invoicing.service";

for (const status of ["Overdue", "Partially Paid"] as const) {
  test(`settles an open invoice stored as ${status}`, async ({ db }) => {
    const company = await createInvoicedCompany(db);
    await db
      .updateTable("salesInvoice")
      .set({ status })
      .where("id", "=", company.invoiceId)
      .where("companyId", "=", company.companyId)
      .execute();
    const paymentId = await company.payment();
    await postPaymentTransaction(db, { ...company.args, paymentId });
    const invoice = await db
      .selectFrom("salesInvoices")
      .select(["status", "balance"])
      .where("id", "=", company.invoiceId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    expect(invoice.status).toEqual("Paid");
    expect(Number(invoice.balance)).toEqual(0);
  });
}

test("posting locks authoritative snapshots, overwrites forged rates, and is idempotent", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const paymentId = await company.payment();
  const result = await postPaymentTransaction(db, {
    ...company.args,
    paymentId
  });
  const row = await db
    .selectFrom("invoiceSettlement")
    .selectAll()
    .where("paymentId", "=", paymentId)
    .executeTakeFirstOrThrow();
  expect(row.sourceAmount).toEqual(110);
  expect(row.appliedAmount).toEqual(100);
  expect(row.sourceExchangeRate).toEqual(1.1);
  expect(row.targetExchangeRate).toEqual(1.1);
  expect(row.fxGainLossAmount).toEqual(0);
  expect(
    (await postPaymentTransaction(db, { ...company.args, paymentId })).journalId
  ).toEqual(result.journalId);
  const journalLines = await db
    .selectFrom("journalLine")
    .select(["accountId", "amount"])
    .where("journalId", "=", result.journalId!)
    .execute();
  expect(
    journalLines.find((line) => line.accountId === company.account("bank"))
      ?.amount
  ).toEqual(100);
});

test("target over-consumption rolls back and leaves the payment draft unchanged", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const paymentId = await company.payment({ amount: 111, sourceAmount: 111 });
  await expect(
    postPaymentTransaction(db, { ...company.args, paymentId })
  ).rejects.toThrow("exceeds");
  const payment = await db
    .selectFrom("payment")
    .select(["status", "journalId"])
    .where("id", "=", paymentId)
    .executeTakeFirstOrThrow();
  expect(payment.status).toEqual("Draft");
  expect(payment.journalId).toEqual(null);
  const draft = await db
    .selectFrom("invoiceSettlement")
    .selectAll()
    .where("paymentId", "=", paymentId)
    .executeTakeFirstOrThrow();
  expect(draft.sourceExchangeRate).toEqual(99);
});

test("prior credit is attributed to its original source and source void is blocked until consumer void", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const sourceId = await company.payment({ noApplication: true, rate: 1 });
  await postPaymentTransaction(db, { ...company.args, paymentId: sourceId });
  const paymentId = await company.payment({ amount: 0, rate: 1.5 });
  await postPaymentTransaction(db, { ...company.args, paymentId });
  const row = await db
    .selectFrom("invoiceSettlement")
    .selectAll()
    .where("paymentId", "=", paymentId)
    .executeTakeFirstOrThrow();
  expect(row.sourcePaymentId).toEqual(sourceId);
  expect(row.sourceExchangeRate).toEqual(1);
  expect(row.fxGainLossAmount).toEqual(10);
  await expect(
    postPaymentTransaction(db, {
      ...company.args,
      paymentId: sourceId,
      type: "void"
    })
  ).rejects.toThrow("consum");
  await postPaymentTransaction(db, {
    ...company.args,
    paymentId,
    type: "void"
  });
  await postPaymentTransaction(db, {
    ...company.args,
    paymentId: sourceId,
    type: "void"
  });
});

test("a sequence fault after settlement replacement rolls the entire post back", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const paymentId = await company.payment();
  const before = await db
    .selectFrom("invoiceSettlement")
    .selectAll()
    .where("paymentId", "=", paymentId)
    .execute();
  await db
    .deleteFrom("sequence")
    .where("companyId", "=", company.companyId)
    .where("table", "=", "journalEntry")
    .execute();
  await expect(
    postPaymentTransaction(db, { ...company.args, paymentId })
  ).rejects.toThrow("no result");
  expect(
    await db
      .selectFrom("invoiceSettlement")
      .selectAll()
      .where("paymentId", "=", paymentId)
      .execute()
  ).toEqual(before);
  const payment = await db
    .selectFrom("payment")
    .select(["status", "journalId"])
    .where("id", "=", paymentId)
    .executeTakeFirstOrThrow();
  expect(payment).toEqual({ status: "Draft", journalId: null });
  expect(
    await db
      .selectFrom("journal")
      .select("id")
      .where("companyId", "=", company.companyId)
      .where("sourceType", "=", "Payment")
      .execute()
  ).toEqual([]);
});

test("with no cutover, a payment against an invoice with no journal posts a Provisional journal on the default receivables account", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  await db
    .updateTable("companySettings")
    .set({ accountingCutoverDate: null })
    .where("id", "=", company.companyId)
    .execute();
  // An invoice posted before every company posted journals: no control line.
  const invoiceId = `${company.companyId}-unjournaled-invoice`;
  await seedBatch({ db }, async (trx) => {
    await trx
      .insertInto("salesInvoice")
      .values({
        id: invoiceId,
        invoiceId,
        customerId: company.customerId,
        currencyCode: "EUR",
        exchangeRate: 1.1,
        status: "Submitted",
        companyId: company.companyId,
        createdBy: "system"
      })
      .execute();
    await trx
      .insertInto("salesInvoiceLine")
      .values({
        invoiceId,
        invoiceLineType: "Service",
        quantity: 1,
        unitPrice: 100,
        unitOfMeasureCode: "EA",
        companyId: company.companyId,
        createdBy: "system"
      })
      .execute();
  });
  const paymentId = await company.payment({ invoiceId });
  const { journalId } = await postPaymentTransaction(db, {
    ...company.args,
    paymentId
  });
  expect(
    await db
      .selectFrom("journal")
      .select(["status", "accountingPeriodId"])
      .where("id", "=", journalId!)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Provisional", accountingPeriodId: null });
  const lines = await db
    .selectFrom("journalLine")
    .select(["accountId", "amount", "description"])
    .where("journalId", "=", journalId!)
    .where("companyId", "=", company.companyId)
    .execute();
  expect(
    lines.find((line) => line.accountId === company.account("bank"))?.amount
  ).toEqual(100);
  expect(
    lines.find((line) => line.accountId === company.account("control"))?.amount
  ).toEqual(-100);
});

test("with no cutover, posting still rejects an invalid bank account", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  await db
    .updateTable("companySettings")
    .set({ accountingCutoverDate: null })
    .where("id", "=", company.companyId)
    .execute();
  await db
    .updateTable("account")
    .set({ active: false })
    .where("id", "=", company.account("bank"))
    .execute();
  const paymentId = await company.payment();
  await expect(
    postPaymentTransaction(db, { ...company.args, paymentId })
  ).rejects.toThrow("Pay from an active Asset account");
  expect(
    (
      await db
        .selectFrom("payment")
        .select("status")
        .where("id", "=", paymentId)
        .executeTakeFirstOrThrow()
    ).status
  ).toEqual("Draft");
});

test("a wrong new-credit control account class cannot create an unbalanced stored ledger", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  await db
    .updateTable("accountDefault")
    .set({
      receivablesAccount: company.account("sales")
    })
    .where("companyId", "=", company.companyId)
    .execute();
  const paymentId = await company.payment({ amount: 165 });
  await expect(
    postPaymentTransaction(db, { ...company.args, paymentId })
  ).rejects.toThrow("account class");
  expect(
    (
      await db
        .selectFrom("payment")
        .select("status")
        .where("id", "=", paymentId)
        .executeTakeFirstOrThrow()
    ).status
  ).toEqual("Draft");
});

test("positive document remainder with zero base carrying remains eligible until its final unit", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const invoiceId = await company.invoice({ amount: 0.01, rate: 16001 });
  const sourceId = await company.payment({
    noApplication: true,
    amount: 160.01,
    rate: 16001
  });
  await postPaymentTransaction(db, { ...company.args, paymentId: sourceId });
  const firstId = await company.payment({
    amount: 0,
    rate: 16001,
    invoiceId,
    sourceAmount: 160,
    appliedAmount: 0.01
  });
  await postPaymentTransaction(db, { ...company.args, paymentId: firstId });
  const partial = await db
    .selectFrom("salesInvoices")
    .select(["status", "balance"])
    .where("id", "=", invoiceId)
    .executeTakeFirstOrThrow();
  expect(partial.status).toEqual("Partially Paid");
  const lastId = await company.payment({
    amount: 0,
    rate: 16001,
    invoiceId,
    sourceAmount: 0.01,
    appliedAmount: 0
  });
  await postPaymentTransaction(db, { ...company.args, paymentId: lastId });
  const final = await db
    .selectFrom("invoiceSettlement")
    .select(["sourceAmount", "appliedAmount", "fxGainLossAmount"])
    .where("paymentId", "=", lastId)
    .executeTakeFirstOrThrow();
  expect(final).toEqual({
    sourceAmount: 0.01,
    appliedAmount: 0,
    fxGainLossAmount: 0
  });
  expect(
    (
      await db
        .selectFrom("salesInvoices")
        .select("status")
        .where("id", "=", invoiceId)
        .executeTakeFirstOrThrow()
    ).status
  ).toEqual("Paid");
});

test("changed defaults preserve original invoice and prior-credit control accounts", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  await db
    .insertInto("account")
    .values(
      ["credit-control", "new-control"].map((name) => ({
        id: company.account(name),
        name,
        class: "Asset" as const,
        incomeBalance: "Balance Sheet" as const,
        companyGroupId: company.groupId,
        createdBy: "system"
      }))
    )
    .execute();
  await db
    .updateTable("accountDefault")
    .set({
      receivablesAccount: company.account("credit-control")
    })
    .where("companyId", "=", company.companyId)
    .execute();
  const sourceId = await company.payment({ noApplication: true });
  await postPaymentTransaction(db, { ...company.args, paymentId: sourceId });
  await db
    .updateTable("accountDefault")
    .set({
      receivablesAccount: company.account("new-control")
    })
    .where("companyId", "=", company.companyId)
    .execute();
  const paymentId = await company.payment({ amount: 0 });
  const result = await postPaymentTransaction(db, {
    ...company.args,
    paymentId
  });
  const lines = await db
    .selectFrom("journalLine")
    .select(["accountId", "amount", "description"])
    .where("journalId", "=", result.journalId!)
    .execute();
  expect(
    lines.find((line) => line.description === "Accounts Receivable")?.accountId
  ).toEqual(company.account("control"));
  expect(
    lines.find(
      (line) => line.description === "Accounts Receivable (credit applied)"
    )?.accountId
  ).toEqual(company.account("credit-control"));
  expect(
    lines.some((line) => line.accountId === company.account("new-control"))
  ).toEqual(false);
});

for (const isAR of [true, false]) {
  test(`${isAR ? "AR" : "AP"} mixed-sign original controls settle their net carrying without fictitious FX`, async ({
    db
  }) => {
    const company = await createInvoicedCompany(db);
    const invoiceId = isAR
      ? company.invoiceId
      : `${company.companyId}-purchase`;
    const controlId = isAR
      ? company.account("control")
      : company.account("payable");
    const paymentId = await company.payment({
      amount: 90,
      rate: 1,
      sourceAmount: 90,
      appliedAmount: 90,
      noApplication: !isAR
    });
    const journal = await db
      .selectFrom("journal")
      .select(["id", "accountingPeriodId"])
      .where("companyId", "=", company.companyId)
      .where("sourceType", "=", "Sales Invoice")
      .executeTakeFirstOrThrow();
    if (isAR) {
      await db
        .updateTable("salesInvoice")
        .set({ exchangeRate: 1 })
        .where("id", "=", invoiceId)
        .where("companyId", "=", company.companyId)
        .execute();
      await db
        .insertInto("salesInvoiceLine")
        .values({
          invoiceId,
          invoiceLineType: "Service",
          quantity: 1,
          unitPrice: -10,
          unitOfMeasureCode: "EA",
          companyId: company.companyId,
          createdBy: "system"
        })
        .execute();
    } else {
      const supplier = await db
        .insertInto("supplier")
        .values({
          name: "Mixed-sign supplier",
          companyId: company.companyId
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      const interaction = await db
        .insertInto("supplierInteraction")
        .values({
          supplierId: supplier.id,
          companyId: company.companyId
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await db
        .insertInto("account")
        .values({
          id: controlId,
          name: "Mixed-sign AP",
          class: "Liability",
          incomeBalance: "Balance Sheet",
          companyGroupId: company.groupId,
          createdBy: "system"
        })
        .execute();
      await db
        .updateTable("accountDefault")
        .set({
          payablesAccount: controlId,
          supplierPaymentDiscountAccount: company.account("discount"),
          supplierWriteOffAccount: company.account("sales")
        })
        .where("companyId", "=", company.companyId)
        .execute();
      await db
        .insertInto("purchaseInvoice")
        .values({
          id: invoiceId,
          invoiceId,
          supplierId: supplier.id,
          supplierInteractionId: interaction.id,
          currencyCode: "EUR",
          exchangeRate: 1,
          status: "Open",
          companyId: company.companyId,
          createdBy: "system"
        })
        .execute();
      await db
        .insertInto("purchaseInvoiceLine")
        .values(
          [100, -10].map((amount) => ({
            invoiceId,
            invoiceLineType: "G/L Account" as const,
            quantity: 1,
            supplierUnitPrice: amount,
            exchangeRate: 1,
            accountId: company.account("loss"),
            companyId: company.companyId,
            createdBy: "system"
          }))
        )
        .execute();
      await db
        .updateTable("payment")
        .set({
          paymentType: "Disbursement",
          customerId: null,
          supplierId: supplier.id
        })
        .where("id", "=", paymentId)
        .where("companyId", "=", company.companyId)
        .execute();
      await db
        .insertInto("invoiceSettlement")
        .values({
          paymentId,
          targetPurchaseInvoiceId: invoiceId,
          sourceAmount: 90,
          appliedAmount: 90,
          sourceExchangeRate: 1,
          targetExchangeRate: 1,
          appliedDate: "2026-09-07",
          companyId: company.companyId,
          createdBy: "system"
        })
        .execute();
    }
    const extraJournal = await db
      .insertInto("journal")
      .values({
        journalEntryId: `${invoiceId}-adjustment`,
        accountingPeriodId: journal.accountingPeriodId,
        companyId: company.companyId,
        sourceType: isAR ? "Sales Invoice" : "Purchase Invoice",
        status: "Posted",
        postingDate: "2026-09-01",
        createdBy: "system"
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await db
      .insertInto("journalLine")
      .values(
        (isAR ? [-10] : [100, -10]).flatMap((amount) =>
          [
            {
              accountId: controlId,
              description: isAR ? "Accounts Receivable" : "Accounts Payable"
            },
            {
              accountId: isAR
                ? company.account("sales")
                : company.account("loss"),
              description: "Invoice offset"
            }
          ].map((line) => ({
            ...line,
            amount,
            quantity: 1,
            journalId: extraJournal.id,
            documentId: invoiceId,
            documentType: "Invoice" as const,
            journalLineReference: invoiceId,
            companyId: company.companyId
          }))
        )
      )
      .execute();
    const result = await postPaymentTransaction(db, {
      ...company.args,
      paymentId
    });
    const settlement = await db
      .selectFrom("invoiceSettlement")
      .select(["sourceAmount", "appliedAmount", "fxGainLossAmount"])
      .where("paymentId", "=", paymentId)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow();
    expect(settlement).toEqual({
      sourceAmount: 90,
      appliedAmount: 90,
      fxGainLossAmount: 0
    });
    const paymentLines = await db
      .selectFrom("journalLine")
      .select(["amount", "accountId"])
      .where("journalId", "=", result.journalId!)
      .where("companyId", "=", company.companyId)
      .execute();
    expect(
      paymentLines
        .filter((line) => line.accountId === controlId)
        .reduce((sum, line) => sum + Number(line.amount), 90)
    ).toEqual(0);
  });
}

test("intercompany invoice settlement retains its original control after defaults change", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const invoiceId = await company.invoice({
    controlDescription: "IC Receivables"
  });
  await db
    .updateTable("accountDefault")
    .set({ receivablesAccount: company.account("bank") })
    .where("companyId", "=", company.companyId)
    .execute();
  const paymentId = await company.payment({ invoiceId });
  const posted = await postPaymentTransaction(db, {
    ...company.args,
    paymentId
  });
  const lines = await db
    .selectFrom("journalLine")
    .select(["accountId", "amount"])
    .where("journalId", "=", posted.journalId!)
    .execute();
  expect(
    lines.find((line) => line.accountId === company.account("control"))?.amount
  ).toEqual(-100);
});

// --- Employee reimbursement payouts -----------------------------------------

test("a full employee payout settles the reimbursement, debiting the payable it was booked to", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const reimbursementId = await company.reimbursement();
  const paymentId = await company.reimbursementPayment({ reimbursementId });
  const result = await postPaymentTransaction(db, {
    ...company.args,
    paymentId
  });
  const row = await db
    .selectFrom("invoiceSettlement")
    .selectAll()
    .where("paymentId", "=", paymentId)
    .executeTakeFirstOrThrow();
  // Exactly one target column is set, and the forged rates were overwritten.
  expect(row.targetReimbursementId).toEqual(reimbursementId);
  expect(row.targetSalesInvoiceId).toEqual(null);
  expect(row.targetPurchaseInvoiceId).toEqual(null);
  expect(row.targetMemoId).toEqual(null);
  expect(Number(row.appliedAmount)).toEqual(620);
  expect(Number(row.sourceAmount)).toEqual(620);
  expect(Number(row.targetExchangeRate)).toEqual(1);
  expect(Number(row.sourceExchangeRate)).toEqual(1);
  expect(Number(row.discountAmount)).toEqual(0);
  expect(Number(row.writeOffAmount)).toEqual(0);

  const journalLines = await db
    .selectFrom("journalLine")
    .innerJoin("account", "account.id", "journalLine.accountId")
    .select([
      "journalLine.accountId as accountId",
      "journalLine.amount as amount",
      "journalLine.description as description",
      "account.class as class"
    ])
    .where("journalLine.journalId", "=", result.journalId!)
    .execute();
  // Stored amounts are NATURAL-balance signed, so the bank credit and the
  // payable debit BOTH store −620 and the journal does NOT sum to zero.
  // Convert to true debit(+)/credit(−) space before asserting it balances:
  // an asset/expense line's stored sign IS its debit sign, a
  // liability/equity/revenue line's is inverted.
  const signedDebit = journalLines.reduce(
    (sum, line) =>
      sum +
      (line.class === "Asset" || line.class === "Expense"
        ? Number(line.amount)
        : -Number(line.amount)),
    0
  );
  expect(signedDebit).toEqual(0);
  const bank = journalLines.find(
    (line) => line.accountId === company.account("bank")
  );
  const payable = journalLines.find(
    (line) => line.accountId === company.account("employee-payable")
  );
  // Bank (Asset) CREDITED 620; employee payable (Liability) DEBITED 620.
  expect(Number(bank?.amount)).toEqual(-620);
  expect(Number(payable?.amount)).toEqual(-620);
  expect(payable?.description).toEqual("Employee Reimbursements Payable");
  // Nothing lands on the AR control account the AR fixture uses.
  expect(
    journalLines.some((line) => line.accountId === company.account("control"))
  ).toEqual(false);

  const payment = await db
    .selectFrom("payment")
    .select(["status", "journalId"])
    .where("id", "=", paymentId)
    .executeTakeFirstOrThrow();
  expect(payment.status).toEqual("Posted");
  expect(payment.journalId).toEqual(result.journalId);
});

test("a partial employee payout leaves the rest of the reimbursement outstanding", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const reimbursementId = await company.reimbursement();
  const first = await company.reimbursementPayment({
    reimbursementId,
    amount: 200,
    appliedAmount: 200
  });
  await postPaymentTransaction(db, { ...company.args, paymentId: first });
  // The remainder is still settleable; over-paying it is not.
  const rest = await company.reimbursementPayment({
    reimbursementId,
    amount: 420,
    appliedAmount: 420
  });
  await postPaymentTransaction(db, { ...company.args, paymentId: rest });
  const rows = await db
    .selectFrom("invoiceSettlement")
    .select(["appliedAmount", "sourceAmount"])
    .where("targetReimbursementId", "=", reimbursementId)
    .execute();
  expect(rows.reduce((sum, row) => sum + Number(row.appliedAmount), 0)).toEqual(
    620
  );
  const overpay = await company.reimbursementPayment({
    reimbursementId,
    amount: 1,
    appliedAmount: 1
  });
  await expect(
    postPaymentTransaction(db, { ...company.args, paymentId: overpay })
  ).rejects.toThrow();
});

test("an employee payout carrying a discount, a second target or a Draft reimbursement is refused", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const reimbursementId = await company.reimbursement();
  const withDiscount = await company.reimbursementPayment({
    reimbursementId,
    appliedAmount: 600,
    discountAmount: 20
  });
  await expect(
    postPaymentTransaction(db, { ...company.args, paymentId: withDiscount })
  ).rejects.toThrow("Unsupported payment settlement target");

  // A second target cannot even be staged: `invoiceSettlement_target_check`
  // is a DB CHECK that exactly one target column is set, so the in-function
  // guard is defence in depth rather than the only barrier.
  const secondTarget = await company.reimbursementPayment({ reimbursementId });
  await expect(
    db
      .updateTable("invoiceSettlement")
      .set({
        targetSalesInvoiceId: company.invoiceId
      })
      .where("paymentId", "=", secondTarget)
      .execute()
  ).rejects.toThrow("invoiceSettlement_target_check");

  const draft = await company.reimbursement({ status: "Draft" });
  const againstDraft = await company.reimbursementPayment({
    reimbursementId: draft
  });
  await expect(
    postPaymentTransaction(db, { ...company.args, paymentId: againstDraft })
  ).rejects.toThrow("status Draft");
});

test("a reimbursement whose stored payable disagrees with its posted journal refuses to pay out", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  // The row records `employee-payable` but the journal credited the
  // liability to `control` — the payout must refuse rather than debit an
  // account the liability was never booked to.
  const reimbursementId = await company.reimbursement({
    journalPayableAccountId: company.account("control")
  });
  const paymentId = await company.reimbursementPayment({ reimbursementId });
  await expect(
    postPaymentTransaction(db, { ...company.args, paymentId })
  ).rejects.toThrow("disagrees with its posted journal");
});

test("a reimbursement with no control account of its own cannot be paid out", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  // No journal at all — the shape a reimbursement has when it POSTED while
  // `accountingEnabled` was false: its employee payable was never credited.
  // Paying it out with accounting on would debit a liability that does not
  // exist, so the missing-control guard must bite. Seeding
  // `targetControlById` from the reimbursement ROW made that guard
  // unreachable for a reimbursement, which is exactly the hole this pins.
  const reimbursementId = await company.reimbursement({ withJournal: false });
  const paymentId = await company.reimbursementPayment({ reimbursementId });
  await expect(
    postPaymentTransaction(db, { ...company.args, paymentId })
  ).rejects.toThrow("Target is missing its original control account");
});

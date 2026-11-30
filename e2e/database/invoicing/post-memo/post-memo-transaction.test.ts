// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { fixtureDatabase } from "@e2e/helpers/database";
import {
  type InvoicedCompany,
  createInvoicedCompany
} from "@e2e/helpers/payment";
import { expect, test } from "@e2e/helpers/test";
import { sql } from "kysely";
import {
  postPaymentTransaction,
  postMemoTransaction
} from "~/modules/invoicing/invoicing.service";

async function memoFixture(f: InvoicedCompany) {
  const id = `${f.companyId}-memo`;
  await f.db
    .updateTable("accountDefault")
    .set({
      salesDiscountAccount: f.account("discount")
    })
    .where("companyId", "=", f.companyId)
    .execute();
  await f.db
    .insertInto("memo")
    .values({
      id,
      memoId: "CREDIT-55",
      companyId: f.companyId,
      customerId: f.customerId,
      direction: "Credit",
      memoDate: "2026-09-07",
      currencyCode: "EUR",
      exchangeRate: 1.1,
      amount: 55,
      createdBy: "system"
    })
    .execute();
  return id;
}
test("memo transaction posts authoritative base50, is idempotent, and reverses actual lines after defaults change", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const memoId = await memoFixture(company);
  const result = await postMemoTransaction(db, { ...company.args, memoId });
  expect(
    (await postMemoTransaction(db, { ...company.args, memoId })).journalId
  ).toEqual(result.journalId);
  const memo = await db
    .selectFrom("memo")
    .selectAll()
    .where("id", "=", memoId)
    .executeTakeFirstOrThrow();
  expect(memo.status).toEqual("Posted");
  expect(memo.reasonAccount).toEqual(company.account("discount"));
  const original = await db
    .selectFrom("journalLine")
    .select(["accountId", "amount"])
    .where("journalId", "=", result.journalId!)
    .execute();
  expect(
    original.find((l) => l.accountId === company.account("control"))?.amount
  ).toEqual(-50);
  expect(
    original.find((l) => l.accountId === company.account("discount"))?.amount
  ).toEqual(50);
  await db
    .updateTable("accountDefault")
    .set({
      receivablesAccount: company.account("bank")
    })
    .where("companyId", "=", company.companyId)
    .execute();
  const reversed = await postMemoTransaction(db, {
    ...company.args,
    type: "void",
    memoId
  });
  await postMemoTransaction(db, { ...company.args, type: "void", memoId });
  const reverseLines = await db
    .selectFrom("journalLine")
    .select(["accountId", "amount"])
    .where("journalId", "=", reversed.journalId!)
    .execute();
  expect(
    reverseLines.find((l) => l.accountId === company.account("control"))?.amount
  ).toEqual(50);
  expect(
    reverseLines.find((l) => l.accountId === company.account("discount"))
      ?.amount
  ).toEqual(-50);
  const journals = await db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("sourceType", "=", "Credit Memo")
    .execute();
  expect(journals.length).toEqual(2);
});
test("memo period lock is rechecked against transaction state, overriding a stale open-period read", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const memoId = await memoFixture(company);
  await db
    .updateTable("accountingPeriod")
    .set({ closeStatus: "Locked" })
    .where("companyId", "=", company.companyId)
    .execute();
  await expect(
    postMemoTransaction(db, { ...company.args, memoId })
  ).rejects.toThrow("locked");
  const row = await db
    .selectFrom("memo")
    .select(["status", "journalId"])
    .where("id", "=", memoId)
    .executeTakeFirstOrThrow();
  expect(row).toEqual({ status: "Draft", journalId: null });
});
test("memo refuses a missing currency and invalid posting accounts without writes", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const memoId = await memoFixture(company);
  await db
    .deleteFrom("currency")
    .where("companyGroupId", "=", company.groupId)
    .where("code", "=", "EUR")
    .execute();
  await expect(
    postMemoTransaction(db, { ...company.args, memoId })
  ).rejects.toThrow("currency");
  await db
    .insertInto("currency")
    .values({
      code: "EUR",
      decimalPlaces: 2,
      companyGroupId: company.groupId,
      createdBy: "system"
    })
    .execute();
  await db
    .updateTable("account")
    .set({ active: false })
    .where("id", "=", company.account("discount"))
    .execute();
  await expect(
    postMemoTransaction(db, { ...company.args, memoId })
  ).rejects.toThrow("posting accounts");
  expect(
    (
      await db
        .selectFrom("memo")
        .select("status")
        .where("id", "=", memoId)
        .executeTakeFirstOrThrow()
    ).status
  ).toEqual("Draft");
});
test("memo journal insertion failure rolls back header, lines and sequence", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const memoId = await memoFixture(company);
  const before = await db
    .selectFrom("sequence")
    .select("next")
    .where("companyId", "=", company.companyId)
    .where("table", "=", "journalEntry")
    .executeTakeFirstOrThrow();
  await expect(
    postMemoTransaction(db, {
      ...company.args,
      memoId,
      userId: `${company.companyId}-missing-user`
    })
  ).rejects.toThrow("foreign key");
  expect(
    (
      await db
        .selectFrom("memo")
        .select("status")
        .where("id", "=", memoId)
        .executeTakeFirstOrThrow()
    ).status
  ).toEqual("Draft");
  expect(
    await db
      .selectFrom("sequence")
      .select("next")
      .where("companyId", "=", company.companyId)
      .where("table", "=", "journalEntry")
      .executeTakeFirstOrThrow()
  ).toEqual(before);
  expect(
    (
      await db
        .selectFrom("journal")
        .select("id")
        .where("companyId", "=", company.companyId)
        .where("sourceType", "=", "Credit Memo")
        .execute()
    ).length
  ).toEqual(0);
});

test("memo currency and tenant checks still apply with no cutover, which posts a Provisional journal", async ({
  db
}) => {
  const otherCompany = await createInvoicedCompany(db);
  const company = await createInvoicedCompany(db);
  const memoId = await memoFixture(company);
  await db
    .updateTable("companySettings")
    .set({ accountingCutoverDate: null })
    .where("id", "=", company.companyId)
    .execute();
  await db
    .updateTable("memo")
    .set({
      currencyCode: "USD",
      exchangeRate: 1.1
    })
    .where("id", "=", memoId)
    .execute();
  await expect(
    postMemoTransaction(db, { ...company.args, memoId })
  ).rejects.toThrow("exchange rate 1");
  const otherMemoId = await memoFixture(otherCompany);
  await expect(
    postMemoTransaction(db, { ...company.args, memoId: otherMemoId })
  ).rejects.toThrow("Memo not found");
  await db
    .updateTable("memo")
    .set({ currencyCode: "EUR", amount: 0.015 })
    .where("id", "=", memoId)
    .execute();
  await expect(
    postMemoTransaction(db, { ...company.args, memoId })
  ).rejects.toThrow("precision");
  await db
    .updateTable("memo")
    .set({ amount: 0.01, exchangeRate: 16001 })
    .where("id", "=", memoId)
    .execute();
  const { journalId } = await postMemoTransaction(db, {
    ...company.args,
    memoId
  });
  expect(
    await db
      .selectFrom("journal")
      .select(["status", "accountingPeriodId"])
      .where("id", "=", journalId!)
      .where("companyId", "=", company.companyId)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Provisional", accountingPeriodId: null });
  expect(
    await db
      .selectFrom("memo")
      .select(["status", "journalId"])
      .where("id", "=", memoId)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Posted", journalId });
});

test("consumed memo cannot be voided until its applying payment is voided", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const memoId = await memoFixture(company);
  const original = await postMemoTransaction(db, { ...company.args, memoId });
  // A payment settles only what posted on or before its date: the memo's.
  const paymentId = await company.payment({
    amount: 0,
    noApplication: true,
    paymentDate: "2026-09-07"
  });
  await db
    .insertInto("invoiceSettlement")
    .values({
      memoId,
      appliedViaPaymentId: paymentId,
      targetSalesInvoiceId: company.invoiceId,
      sourceAmount: 55,
      appliedAmount: 50,
      sourceExchangeRate: 1.1,
      targetExchangeRate: 1.1,
      appliedDate: "2026-09-07",
      companyId: company.companyId,
      createdBy: "system"
    })
    .execute();
  await postPaymentTransaction(db, { ...company.args, paymentId });
  await expect(
    postMemoTransaction(db, { ...company.args, memoId, type: "void" })
  ).rejects.toThrow("consumed");
  expect(
    await db
      .selectFrom("memo")
      .select(["status", "journalId"])
      .where("id", "=", memoId)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Posted", journalId: original.journalId });
  expect(
    (
      await db
        .selectFrom("journal")
        .select("id")
        .where("companyId", "=", company.companyId)
        .where("sourceType", "=", "Credit Memo")
        .execute()
    ).length
  ).toEqual(1);
  await postPaymentTransaction(db, {
    ...company.args,
    paymentId,
    type: "void"
  });
  await postMemoTransaction(db, { ...company.args, memoId, type: "void" });
  expect(
    (
      await db
        .selectFrom("memo")
        .select("status")
        .where("id", "=", memoId)
        .executeTakeFirstOrThrow()
    ).status
  ).toEqual("Voided");
});

test("draft memo reservation does not prevent memo void", async ({ db }) => {
  const company = await createInvoicedCompany(db);
  const memoId = await memoFixture(company);
  await postMemoTransaction(db, { ...company.args, memoId });
  const paymentId = await company.payment({ amount: 0, noApplication: true });
  await db
    .insertInto("invoiceSettlement")
    .values({
      memoId,
      appliedViaPaymentId: paymentId,
      targetSalesInvoiceId: company.invoiceId,
      sourceAmount: 55,
      appliedAmount: 50,
      sourceExchangeRate: 1.1,
      targetExchangeRate: 1.1,
      appliedDate: "2026-09-07",
      companyId: company.companyId,
      createdBy: "system"
    })
    .execute();
  await postMemoTransaction(db, { ...company.args, memoId, type: "void" });
  await expect(
    postPaymentTransaction(db, { ...company.args, paymentId })
  ).rejects.toThrow();
});

/**
 * A contract cancellation credit for September against a contract line whose
 * position holds `deferred` of Deferred Revenue (an invoice already posted).
 */
async function contractMemoFixture(
  f: InvoicedCompany,
  { memoAmount, deferred }: { memoAmount: number; deferred: number }
) {
  const contractId = `${f.companyId}-contract`;
  const contractLineId = `${f.companyId}-contract-line`;
  const memoId = `${f.companyId}-contract-memo`;
  await fixtureDatabase(f.db)
    .transaction()
    .execute(async (trx) => {
      await trx
        .insertInto("account")
        .values(
          [
            { name: "deferred", class: "Liability" as const },
            { name: "contract-asset", class: "Asset" as const }
          ].map((row) => ({
            id: f.account(row.name),
            name: row.name,
            class: row.class,
            incomeBalance: "Balance Sheet" as const,
            companyGroupId: f.groupId,
            createdBy: "system"
          }))
        )
        .execute();
      await trx
        .updateTable("accountDefault")
        .set({
          deferredRevenueAccount: f.account("deferred"),
          contractAssetAccount: f.account("contract-asset")
        })
        .where("companyId", "=", f.companyId)
        .execute();
      // The contract line names an item this fixture has no reason to build;
      // only the position and the credited rows matter here.
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      await trx
        .insertInto("customerContract")
        .values({
          id: contractId,
          customerContractId: "CON-TEST",
          name: "Test contract",
          status: "Active",
          customerId: f.customerId,
          closeDate: "2026-07-01",
          startDate: "2026-07-01",
          currencyCode: "USD",
          companyId: f.companyId,
          createdBy: "system"
        })
        .execute();
      await trx
        .insertInto("customerContractLine")
        .values({
          id: contractLineId,
          customerContractId: contractId,
          revenueType: "Recurring",
          rateUnit: "Month",
          itemId: `${f.companyId}-item`,
          rate: 420,
          startDate: "2026-07-01",
          companyId: f.companyId,
          createdBy: "system"
        })
        .execute();
      await sql`SET LOCAL session_replication_role = origin`.execute(trx);
      await trx
        .insertInto("customerContractLedgerEntry")
        .values({
          customerContractId: contractId,
          customerContractLineId: contractLineId,
          entryType: "Invoice",
          postingDate: "2026-09-01",
          deferredAmount: deferred,
          deferredBase: deferred,
          companyId: f.companyId,
          createdBy: "system"
        })
        .execute();
      await trx
        .insertInto("memo")
        .values({
          id: memoId,
          memoId: "CREDIT-CON",
          companyId: f.companyId,
          customerId: f.customerId,
          customerContractId: contractId,
          direction: "Credit",
          memoDate: "2026-09-07",
          currencyCode: "USD",
          exchangeRate: 1,
          amount: memoAmount,
          createdBy: "system"
        })
        .execute();
      await trx
        .insertInto("customerContractInvoiceLine")
        .values({
          customerContractId: contractId,
          customerContractLineId: contractLineId,
          periodStart: "2026-09-01",
          periodEnd: "2026-09-30",
          units: 1,
          isAdjustment: true,
          unitPrice: -memoAmount,
          amount: -memoAmount,
          memoId,
          companyId: f.companyId,
          createdBy: "system"
        })
        .execute();
    });
  return { memoId, contractLineId };
}

test("contract credit memo debits Deferred Revenue within the line's deferred pool", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const { memoId } = await contractMemoFixture(company, {
    memoAmount: 140,
    deferred: 420
  });
  const { journalId } = await postMemoTransaction(db, {
    ...company.args,
    memoId
  });
  const lines = await db
    .selectFrom("journalLine")
    .select(["accountId", "amount", "description"])
    .where("journalId", "=", journalId!)
    .orderBy("accountId")
    .execute();
  expect(lines).toEqual([
    {
      accountId: company.account("control"),
      amount: -140,
      description: "Accounts Receivable"
    },
    {
      accountId: company.account("deferred"),
      amount: -140,
      description: "Deferred Revenue"
    }
  ]);
  const memo = await db
    .selectFrom("memo")
    .select(["status", "reasonAccount"])
    .where("id", "=", memoId)
    .executeTakeFirstOrThrow();
  expect(memo).toEqual({
    status: "Posted",
    reasonAccount: company.account("deferred")
  });
  const entry = await db
    .selectFrom("customerContractLedgerEntry")
    .select([
      "entryType",
      "deferredAmount",
      "assetAmount",
      "memoId",
      "journalId"
    ])
    .where("companyId", "=", company.companyId)
    .where("entryType", "=", "Credit Memo")
    .executeTakeFirstOrThrow();
  expect(entry).toEqual({
    entryType: "Credit Memo",
    deferredAmount: -140,
    assetAmount: 0,
    memoId,
    journalId
  });
});

test("contract credit memo beyond the deferred pool debits Contract Assets for the rest", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const { memoId } = await contractMemoFixture(company, {
    memoAmount: 500,
    deferred: 420
  });
  const { journalId } = await postMemoTransaction(db, {
    ...company.args,
    memoId
  });
  const lines = await db
    .selectFrom("journalLine")
    .select(["accountId", "amount"])
    .where("journalId", "=", journalId!)
    .execute();
  const byAccount = Object.fromEntries(
    lines.map((l) => [l.accountId, l.amount])
  );
  // AR credited 500; Deferred Revenue (liability) debited 420 and
  // Contract Assets (asset) debited 80, each at its natural-balance sign.
  expect(byAccount).toEqual({
    [company.account("control")]: -500,
    [company.account("deferred")]: -420,
    [company.account("contract-asset")]: 80
  });
});

test("an RMA credit memo carrying tax books its net to Sales Returns and its tax to Tax Received", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  // 66 EUR at 1.1: 55 net (50 base) and 11 tax (10 base), as Issue
  // Credit stores a return credited at 20% — `amount` is the gross.
  await db
    .insertInto("account")
    .values(
      [
        { name: "returns", class: "Revenue" as const },
        { name: "tax-received", class: "Liability" as const }
      ].map((row) => ({
        id: company.account(row.name),
        name: row.name,
        class: row.class,
        incomeBalance:
          row.class === "Liability"
            ? ("Balance Sheet" as const)
            : ("Income Statement" as const),
        companyGroupId: company.groupId,
        createdBy: "system"
      }))
    )
    .execute();
  await db
    .updateTable("accountDefault")
    .set({
      salesReturnsAccount: company.account("returns"),
      taxReceivedAccount: company.account("tax-received")
    })
    .where("companyId", "=", company.companyId)
    .execute();
  const memoId = `${company.companyId}-rma-credit`;
  await fixtureDatabase(db)
    .transaction()
    .execute(async (trx) => {
      // The memo names a return order this fixture has no reason to build.
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      await trx
        .insertInto("memo")
        .values({
          id: memoId,
          memoId: "CREDIT-RMA",
          companyId: company.companyId,
          customerId: company.customerId,
          salesReturnOrderId: `${company.companyId}-return-order`,
          direction: "Credit",
          memoDate: "2026-09-07",
          currencyCode: "EUR",
          exchangeRate: 1.1,
          amount: 66,
          taxAmount: 11,
          createdBy: "system"
        })
        .execute();
    });

  const { journalId } = await postMemoTransaction(db, {
    ...company.args,
    memoId
  });

  const lines = await db
    .selectFrom("journalLine")
    .select(["accountId", "amount"])
    .where("journalId", "=", journalId!)
    .where("companyId", "=", company.companyId)
    .execute();
  const amountOn = (name: string) =>
    lines.find((line) => line.accountId === company.account(name))?.amount;
  // Cr AR 60 / Dr Sales Returns 50 / Dr Tax Received 10, each signed by
  // its account's natural balance.
  expect(lines).toHaveLength(3);
  expect(amountOn("control")).toEqual(-60);
  expect(amountOn("returns")).toEqual(-50);
  expect(amountOn("tax-received")).toEqual(-10);

  // The credit reverses tax the invoice recorded: negative in the ledger.
  const ledger = await db
    .selectFrom("taxLedger")
    .select(["taxableAmount", "taxAmount", "documentTaxAmount"])
    .where("documentId", "=", memoId)
    .where("companyId", "=", company.companyId)
    .execute();
  expect(
    ledger.map((row) => ({
      taxableAmount: Number(row.taxableAmount),
      taxAmount: Number(row.taxAmount),
      documentTaxAmount: Number(row.documentTaxAmount)
    }))
  ).toEqual([{ taxableAmount: -50, taxAmount: -10, documentTaxAmount: -11 }]);
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The void of a payment dated before the cutover builds the payment's
// journal again. The processor fee the payment withheld is not stored on it:
// the rebuild reads it from the payment's integration mapping, as the
// posting received it, else off the payment's own journal.

import { MISSING_PROCESSOR_FEE_ACCOUNT_ERROR } from "@carbon/database/payment-processor-fee";
import { seed } from "@e2e/helpers/company";
import { fixtureDatabase } from "@e2e/helpers/database";
import {
  type InvoicedCompany,
  createInvoicedCompany
} from "@e2e/helpers/payment";
import { expect, test } from "@e2e/helpers/test";
import { sql } from "kysely";
import { postPaymentTransaction } from "~/modules/invoicing/invoicing.service";

const FEE_DESCRIPTION = "Stripe processing fee — in_test";

/**
 * A payment of 165 EUR at 1.1 (150 base), posted on 2026-09-07 with a 2.2 EUR
 * fee (2 base) on `feeAccount`, as `recordStripeConnectPayment` posts it.
 * With `mapping`, the payment's Stripe Connect mapping records the fee.
 */
async function postWithFee(
  f: InvoicedCompany,
  { mapping }: { mapping: boolean }
): Promise<{ paymentId: string; feeAccount: string }> {
  const feeAccount = f.account("fee");
  await seed(f, async (trx) => {
    await trx
      .insertInto("account")
      .values({
        id: feeAccount,
        name: "fee",
        class: "Expense",
        incomeBalance: "Income Statement",
        companyGroupId: f.groupId,
        createdBy: "system"
      })
      .execute();
  });
  const paymentId = await f.payment({ amount: 165 });
  if (mapping) {
    await f.db
      .insertInto("externalIntegrationMapping")
      .values({
        companyId: f.companyId,
        integration: "stripe-connect",
        entityType: "payment",
        entityId: paymentId,
        externalId: "in_test",
        metadata: { feeAmount: 2.2, feeCurrency: "EUR" }
      })
      .execute();
  }
  await postPaymentTransaction(f.db, {
    ...f.args,
    paymentId,
    fee: { amount: 2.2, accountId: feeAccount, description: FEE_DESCRIPTION }
  });
  return { paymentId, feeAccount };
}

/** Moves the cutover past the payment's posting date, so its void builds the
 *  journal again. */
async function cutOverAfterPosting(f: InvoicedCompany) {
  await f.db
    .updateTable("companySettings")
    .set({ accountingCutoverDate: "2026-09-10" })
    .where("id", "=", f.companyId)
    .execute();
}

async function voidLines(f: InvoicedCompany, paymentId: string) {
  const { journalId } = await postPaymentTransaction(f.db, {
    ...f.args,
    today: "2026-09-12",
    type: "void",
    paymentId
  });
  const lines = await f.db
    .selectFrom("journalLine")
    .select(["accountId", "amount", "description"])
    .where("companyId", "=", f.companyId)
    .where("journalId", "=", journalId!)
    .execute();
  return lines
    .map((line) => ({ ...line, amount: Number(line.amount) }))
    .sort((a, b) => (a.description ?? "").localeCompare(b.description ?? ""));
}

test("the void of a payment before the cutover books the processor fee its mapping records", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const { paymentId, feeAccount } = await postWithFee(company, {
    mapping: true
  });
  // The integration names its own fee account.
  await fixtureDatabase(db)
    .transaction()
    .execute(async (trx) => {
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      await trx
        .insertInto("companyIntegration")
        .values({
          id: "stripe-connect",
          companyId: company.companyId,
          metadata: { paymentFeeAccount: feeAccount }
        })
        .execute();
      // The reset nulled the journal of a payment dated before the cutover,
      // so nothing can be read off it.
      await trx
        .updateTable("payment")
        .set({ journalId: null })
        .where("id", "=", paymentId)
        .where("companyId", "=", company.companyId)
        .execute();
    });
  await cutOverAfterPosting(company);

  expect(await voidLines(company, paymentId)).toEqual([
    {
      accountId: company.account("control"),
      amount: 100,
      description: "VOID: Accounts Receivable"
    },
    {
      accountId: company.account("control"),
      amount: 50,
      description: "VOID: Accounts Receivable (on-account credit)"
    },
    {
      accountId: company.account("bank"),
      amount: -148,
      description: "VOID: Bank / Cash"
    },
    {
      accountId: feeAccount,
      amount: -2,
      description: `VOID: ${FEE_DESCRIPTION}`
    }
  ]);
});

test("the void of a payment before the cutover refuses a mapped fee with no account to take it", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const { paymentId } = await postWithFee(company, { mapping: true });
  await cutOverAfterPosting(company);
  // No integration fee account, and no service charge default.
  await db
    .deleteFrom("accountDefault")
    .where("companyId", "=", company.companyId)
    .execute();
  await expect(
    postPaymentTransaction(db, {
      ...company.args,
      today: "2026-09-12",
      type: "void",
      paymentId
    })
  ).rejects.toThrow(MISSING_PROCESSOR_FEE_ACCOUNT_ERROR);
});

test("the void of a payment before the cutover with no mapping reads the fee off its journal", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const { paymentId, feeAccount } = await postWithFee(company, {
    mapping: false
  });
  await cutOverAfterPosting(company);
  const lines = await voidLines(company, paymentId);
  expect(lines.find((line) => line.accountId === feeAccount)).toEqual({
    accountId: feeAccount,
    amount: -2,
    description: `VOID: ${FEE_DESCRIPTION}`
  });
  expect(
    lines.find((line) => line.accountId === company.account("bank"))?.amount
  ).toEqual(-148);
});

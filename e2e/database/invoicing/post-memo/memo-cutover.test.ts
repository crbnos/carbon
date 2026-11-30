// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A memo around the accounting cutover: the Sales Returns default falls back
// to Sales before the cutover, and the void of a customer credit memo dated
// before the cutover that credits a contract or a rental agreement refuses.

import { fixtureDatabase } from "@e2e/helpers/database";
import {
  type InvoicedCompany,
  createInvoicedCompany
} from "@e2e/helpers/payment";
import { expect, test } from "@e2e/helpers/test";
import { sql } from "kysely";
import {
  postMemoTransaction,
  MEMO_CREDIT_VOID_BEFORE_CUTOVER_ERROR
} from "~/modules/invoicing/invoicing.service";

/** A Draft customer credit memo of 55 EUR at 1.1 (50 base). */
async function creditMemo(
  f: InvoicedCompany,
  { id, salesReturnOrderId }: { id: string; salesReturnOrderId?: string }
): Promise<string> {
  const memoId = `${f.companyId}-${id}`;
  await fixtureDatabase(f.db)
    .transaction()
    .execute(async (trx) => {
      await trx
        .updateTable("accountDefault")
        .set({ salesDiscountAccount: f.account("discount") })
        .where("companyId", "=", f.companyId)
        .execute();
      // The memo names a return order this fixture has no reason to build.
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      await trx
        .insertInto("memo")
        .values({
          id: memoId,
          memoId: id.toUpperCase(),
          companyId: f.companyId,
          customerId: f.customerId,
          salesReturnOrderId,
          direction: "Credit",
          memoDate: "2026-09-07",
          currencyCode: "EUR",
          exchangeRate: 1.1,
          amount: 55,
          createdBy: "system"
        })
        .execute();
    });
  return memoId;
}

test("before the cutover a return credit memo with no Sales Returns default books to Sales, with no stand-in", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  await db
    .updateTable("companySettings")
    .set({ accountingCutoverDate: null })
    .where("id", "=", company.companyId)
    .execute();
  const memoId = await creditMemo(company, {
    id: "return-credit",
    salesReturnOrderId: `${company.companyId}-return-order`
  });
  const { journalId } = await postMemoTransaction(db, {
    ...company.args,
    memoId
  });

  const journal = await db
    .selectFrom("journal")
    .select(["status", "accountingPeriodId"])
    .where("id", "=", journalId!)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(journal).toEqual({
    status: "Provisional",
    accountingPeriodId: null
  });
  const lines = await db
    .selectFrom("journalLine")
    .select(["accountId", "amount", "accountDefaultRole"])
    .where("journalId", "=", journalId!)
    .where("companyId", "=", company.companyId)
    .orderBy("accountId")
    .execute();
  expect(lines).toEqual([
    {
      accountId: company.account("control"),
      amount: -50,
      accountDefaultRole: null
    },
    {
      accountId: company.account("sales"),
      amount: -50,
      accountDefaultRole: null
    }
  ]);
  const memo = await db
    .selectFrom("memo")
    .select("reasonAccount")
    .where("id", "=", memoId)
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  expect(memo.reasonAccount).toEqual(company.account("sales"));
});

test("the void of a credit memo dated before the cutover that credits a contract or a rental agreement refuses", async ({
  db
}) => {
  const company = await createInvoicedCompany(db);
  const contractMemo = await creditMemo(company, { id: "contract-credit" });
  const rentalMemo = await creditMemo(company, { id: "rental-credit" });
  for (const memoId of [contractMemo, rentalMemo]) {
    await postMemoTransaction(db, { ...company.args, memoId });
  }
  // The memos credit a contract and a rental agreement this fixture has
  // no reason to build. A posted memo refuses the change, so the trigger
  // is off for it.
  await fixtureDatabase(db)
    .transaction()
    .execute(async (trx) => {
      await sql`SET LOCAL session_replication_role = replica`.execute(trx);
      await sql`UPDATE "memo" SET
            "customerContractId" = CASE WHEN "id" = ${contractMemo} THEN ${`${company.companyId}-contract`} END,
            "rentalAgreementId" = CASE WHEN "id" = ${rentalMemo} THEN ${`${company.companyId}-rental`} END
          WHERE "companyId" = ${company.companyId}
            AND "id" IN (${contractMemo}, ${rentalMemo})`.execute(trx);
    });
  // The cutover now falls after the memos' posting date.
  await db
    .updateTable("companySettings")
    .set({ accountingCutoverDate: "2026-09-10" })
    .where("id", "=", company.companyId)
    .execute();

  for (const memoId of [contractMemo, rentalMemo]) {
    await expect(
      postMemoTransaction(db, {
        ...company.args,
        today: "2026-09-12",
        type: "void",
        memoId
      })
    ).rejects.toThrow(MEMO_CREDIT_VOID_BEFORE_CUTOVER_ERROR);
  }
  const memos = await db
    .selectFrom("memo")
    .select("status")
    .where("companyId", "=", company.companyId)
    .where("id", "in", [contractMemo, rentalMemo])
    .execute();
  expect(memos).toEqual([{ status: "Posted" }, { status: "Posted" }]);
});

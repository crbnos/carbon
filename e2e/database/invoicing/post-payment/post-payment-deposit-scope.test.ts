// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A customer deposit (a receipt naming a rental agreement or sales order) funds
// only invoices that bill its own document. Before this, any later payment of
// the customer drew it in date order — RA000001's deposit paid RA000003's
// invoice. Posting re-derives funding, so these run through the post itself: a
// crafted Draft cannot get past it.
import { postPaymentTransaction } from "~/modules/invoicing/invoicing.service";
import { locationOf } from "../../../helpers/company";
import { type Db } from "../../../helpers/database";
import { createInvoicedCompany } from "../../../helpers/payment";
import { expect, test } from "../../../helpers/test";

async function createDeposit(db: Db) {
  const f = await createInvoicedCompany(db);
  const locationId = `${f.companyId}-location`;
  const agreement = (n: number) => `${f.companyId}-ra-${n}`;
  await f.db
    .updateTable("accountDefault")
    .set({ prepaymentAccount: f.account("employee-payable") })
    .where("companyId", "=", f.companyId)
    .execute();
  await f.db
    .insertInto("location")
    .values(locationOf({ companyId: f.companyId }, locationId))
    .execute();
  await f.db
    .insertInto("rentalAgreement")
    .values(
      [1, 3].map((n) => ({
        id: agreement(n),
        rentalAgreementId: `RA-DEP-${n}`,
        customerId: f.customerId,
        locationId,
        currencyCode: "EUR",
        discountRate: 0,
        startDate: "2026-09-01",
        status: "Active" as const,
        companyId: f.companyId,
        createdBy: "system"
      }))
    )
    .execute();
  /** Make an invoice bill a rental agreement, as a rent line does. */
  const bills = (invoiceId: string, n: number) =>
    f.db
      .updateTable("salesInvoiceLine")
      .set({ rentalAgreementId: agreement(n) })
      .where("invoiceId", "=", invoiceId)
      .where("companyId", "=", f.companyId)
      .execute();
  /** Make a Draft payment a deposit for a rental agreement. */
  const depositFor = (paymentId: string, n: number) =>
    f.db
      .updateTable("payment")
      .set({ rentalAgreementId: agreement(n) })
      .where("id", "=", paymentId)
      .where("companyId", "=", f.companyId)
      .execute();
  return { ...f, agreement, bills, depositFor };
}

test("a posted deposit pays only invoices of its own rental agreement", async ({
  db
}) => {
  const deposit = await createDeposit(db);
  // The fixture's invoice bills RA 3; a second invoice bills RA 1.
  await deposit.bills(deposit.invoiceId, 3);
  const ownInvoice = await deposit.invoice();
  await deposit.bills(ownInvoice, 1);

  const depositId = await deposit.payment({ noApplication: true });
  await deposit.depositFor(depositId, 1);
  await postPaymentTransaction(deposit.db, {
    ...deposit.args,
    paymentId: depositId
  });

  // A zero-cash payment for RA 3's invoice has only RA 1's deposit to draw
  // on, which it may not.
  const other = await deposit.payment({
    amount: 0,
    invoiceId: deposit.invoiceId
  });
  await expect(
    postPaymentTransaction(deposit.db, { ...deposit.args, paymentId: other })
  ).rejects.toThrow(
    `Insufficient payment funding for target: ${deposit.invoiceId}`
  );
  const unposted = await deposit.db
    .selectFrom("payment")
    .select(["status", "journalId"])
    .where("id", "=", other)
    .executeTakeFirstOrThrow();
  expect(unposted).toEqual({ status: "Draft", journalId: null });

  // The same deposit pays RA 1's invoice, released off the prepayment
  // account rather than receivables.
  const own = await deposit.payment({ amount: 0, invoiceId: ownInvoice });
  const posted = await postPaymentTransaction(deposit.db, {
    ...deposit.args,
    paymentId: own
  });
  const settlement = await deposit.db
    .selectFrom("invoiceSettlement")
    .selectAll()
    .where("paymentId", "=", own)
    .executeTakeFirstOrThrow();
  expect(settlement).toMatchObject({
    targetSalesInvoiceId: ownInvoice,
    sourcePaymentId: depositId,
    sourceAmount: 110,
    appliedAmount: 100
  });
  const prepayment = await deposit.db
    .selectFrom("journalLine")
    .select("amount")
    .where("journalId", "=", posted.journalId!)
    .where("accountId", "=", deposit.account("employee-payable"))
    .execute();
  expect(prepayment.length).toBeGreaterThan(0);
});

test("a deposit payment is refused on another rental agreement's invoice", async ({
  db
}) => {
  const deposit = await createDeposit(db);
  await deposit.bills(deposit.invoiceId, 3);
  const paymentId = await deposit.payment({ invoiceId: deposit.invoiceId });
  await deposit.depositFor(paymentId, 1);
  await expect(
    postPaymentTransaction(deposit.db, { ...deposit.args, paymentId })
  ).rejects.toThrow(
    "A deposit for RA-DEP-1 can only be applied to that agreement's invoices"
  );
  // Applied to its own agreement's invoice, it posts.
  await deposit.bills(deposit.invoiceId, 1);
  await postPaymentTransaction(deposit.db, { ...deposit.args, paymentId });
  const settlement = await deposit.db
    .selectFrom("invoiceSettlement")
    .selectAll()
    .where("paymentId", "=", paymentId)
    .executeTakeFirstOrThrow();
  expect(settlement).toMatchObject({
    sourcePaymentId: null,
    sourceAmount: 110,
    appliedAmount: 100
  });
});

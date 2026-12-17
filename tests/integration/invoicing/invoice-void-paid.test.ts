// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An invoice with a posted payment applied cannot be voided: the void would
// leave the settlement standing against a voided invoice. Payment posting
// never writes Paid to the invoice; its status is derived from the
// settlements, so that is what the void must read. An accounting sync does
// write Paid (a bill paid in Xero), and that refuses the void too.

import { type Company, USER, unwrap, seedBatch } from "@tests/helpers/company";
import {
  payInvoice,
  postServiceInvoice,
  postSuppliesInvoice
} from "@tests/helpers/documents";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import {
  PURCHASE_INVOICE_SETTLED_VOID_ERROR,
  postPayment,
  postPurchaseInvoice,
  postSalesInvoice,
  SALES_INVOICE_SETTLED_VOID_ERROR
} from "~/modules/invoicing/invoicing.service";
import { invokePosting } from "~/modules/shared/shared.service";

/** Pays 30 of the supplies invoice's 60 with a posted disbursement. */
async function payPartOfPurchaseInvoice(company: Company, invoiceId: string) {
  const paymentId = `${company.prefix}-disbursement`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("payment")
      .values({
        id: paymentId,
        paymentId: "PAY-2",
        paymentType: "Disbursement",
        supplierId: company.supplierId,
        paymentDate: company.today,
        postingDate: company.today,
        currencyCode: "USD",
        totalAmount: 30,
        exchangeRate: 1,
        bankAccount: company.account("bank"),
        status: "Draft",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("invoiceSettlement")
      .values({
        paymentId,
        targetPurchaseInvoiceId: invoiceId,
        sourceAmount: 30,
        appliedAmount: 30,
        sourceExchangeRate: 1,
        targetExchangeRate: 1,
        appliedDate: company.today,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-payment",
      { type: "post", paymentId },
      postPayment
    )
  );
}

/** A Posted receipt settling the sales invoice with `amounts`, seeded as
 *  posted: the void reads the settlement, not the payment's journal. */
async function seedPostedReceipt(
  company: Company,
  invoiceId: string,
  amounts: {
    sourceAmount: number;
    appliedAmount: number;
    writeOffAmount?: number;
  }
) {
  const paymentId = `${company.prefix}-posted-receipt`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("payment")
      .values({
        id: paymentId,
        paymentId: "PAY-3",
        paymentType: "Receipt",
        customerId: company.customerId,
        paymentDate: company.today,
        postingDate: company.today,
        currencyCode: "USD",
        totalAmount: amounts.sourceAmount,
        exchangeRate: 1,
        bankAccount: company.account("bank"),
        status: "Posted",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("invoiceSettlement")
      .values({
        paymentId,
        targetSalesInvoiceId: invoiceId,
        sourceAmount: amounts.sourceAmount,
        appliedAmount: amounts.appliedAmount,
        writeOffAmount: amounts.writeOffAmount ?? 0,
        sourceExchangeRate: 1,
        targetExchangeRate: 1,
        appliedDate: company.today,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
}

function voidSales(company: Company, invoiceId: string) {
  return invokePosting(
    handlesOf(company.ctx),
    "post-sales-invoice",
    { type: "void", invoiceId },
    postSalesInvoice
  );
}

function voidPurchase(company: Company, invoiceId: string) {
  return invokePosting(
    handlesOf(company.ctx),
    "post-purchase-invoice",
    { type: "void", invoiceId },
    postPurchaseInvoice
  );
}

function salesInvoiceStatus(company: Company, invoiceId: string) {
  return company.db
    .selectFrom("salesInvoice")
    .select("status")
    .where("id", "=", invoiceId)
    .executeTakeFirstOrThrow();
}

test("a paid sales invoice's void is refused", async ({ company }) => {
  const invoiceId = await postServiceInvoice(company);
  await payInvoice(company, invoiceId);

  const voided = await voidSales(company, invoiceId);

  expect(voided.error?.message).toBe(SALES_INVOICE_SETTLED_VOID_ERROR);
  expect(
    await company.db
      .selectFrom("salesInvoices")
      .select("status")
      .where("id", "=", invoiceId)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Paid" });
});

test("a partially paid purchase invoice's void is refused", async ({
  company
}) => {
  const invoiceId = await postSuppliesInvoice(company);
  await payPartOfPurchaseInvoice(company, invoiceId);

  const voided = await voidPurchase(company, invoiceId);

  expect(voided.error?.message).toBe(PURCHASE_INVOICE_SETTLED_VOID_ERROR);
  expect(
    await company.db
      .selectFrom("purchaseInvoices")
      .select("status")
      .where("id", "=", invoiceId)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Partially Paid" });
});

test("a sales invoice settled only by a write-off cannot be voided", async ({
  company
}) => {
  const invoiceId = await postServiceInvoice(company);
  // No cash applied: the receipt writes the balance off.
  await seedPostedReceipt(company, invoiceId, {
    sourceAmount: 0,
    appliedAmount: 0,
    writeOffAmount: 100
  });

  const voided = await voidSales(company, invoiceId);

  expect(voided.error?.message).toBe(SALES_INVOICE_SETTLED_VOID_ERROR);
  expect(await salesInvoiceStatus(company, invoiceId)).not.toEqual({
    status: "Voided"
  });
});

test("a sales invoice whose settlement the view sums to nothing cannot be voided", async ({
  company
}) => {
  const invoiceId = await postServiceInvoice(company);
  // The view sums the source amount first, so this settlement counts
  // as 0 there and the invoice reads as neither Paid nor Partially Paid.
  await seedPostedReceipt(company, invoiceId, {
    sourceAmount: 0,
    appliedAmount: 1
  });
  const view = await company.db
    .selectFrom("salesInvoices")
    .select("status")
    .where("id", "=", invoiceId)
    .executeTakeFirstOrThrow();
  expect(["Paid", "Partially Paid"]).not.toContain(view.status);

  const voided = await voidSales(company, invoiceId);

  expect(voided.error?.message).toBe(SALES_INVOICE_SETTLED_VOID_ERROR);
  expect(await salesInvoiceStatus(company, invoiceId)).not.toEqual({
    status: "Voided"
  });
});

test("a Credit Note Issued sales invoice with a posted payment cannot be voided", async ({
  company
}) => {
  const invoiceId = await postServiceInvoice(company);
  await seedPostedReceipt(company, invoiceId, {
    sourceAmount: 100,
    appliedAmount: 100
  });
  // The view shows a base status such as Credit Note Issued as it is,
  // never Paid, whatever settles the invoice.
  await seedBatch(company, (trx) =>
    trx
      .updateTable("salesInvoice")
      .set({ status: "Credit Note Issued" })
      .where("id", "=", invoiceId)
      .execute()
  );

  const voided = await voidSales(company, invoiceId);

  expect(voided.error?.message).toBe(SALES_INVOICE_SETTLED_VOID_ERROR);
  expect(await salesInvoiceStatus(company, invoiceId)).toEqual({
    status: "Credit Note Issued"
  });
});

test("a purchase invoice an accounting sync marked Paid cannot be voided", async ({
  company
}) => {
  const invoiceId = await postSuppliesInvoice(company);
  // No settlement in Carbon: the bill was paid in the accounting system.
  await seedBatch(company, (trx) =>
    trx
      .updateTable("purchaseInvoice")
      .set({ status: "Paid" })
      .where("id", "=", invoiceId)
      .execute()
  );

  const voided = await voidPurchase(company, invoiceId);

  expect(voided.error?.message).toBe(PURCHASE_INVOICE_SETTLED_VOID_ERROR);
  expect(
    await company.db
      .selectFrom("purchaseInvoice")
      .select("status")
      .where("id", "=", invoiceId)
      .executeTakeFirstOrThrow()
  ).toEqual({ status: "Paid" });
});

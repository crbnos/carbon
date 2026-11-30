// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  postMemoTransaction,
  postPaymentTransaction
} from "~/modules/invoicing/invoicing.service";
import {
  type InvoicedCompany,
  createInvoicedCompany
} from "../../../helpers/payment";
import { expect, test } from "../../../helpers/test";
async function party(f: InvoicedCompany, isAR: boolean) {
  if (isAR) {
    await f.db
      .updateTable("accountDefault")
      .set({
        salesDiscountAccount: f.account("discount")
      })
      .where("companyId", "=", f.companyId)
      .execute();
    return { id: f.customerId, control: f.account("control") };
  }
  const supplier = await f.db
    .insertInto("supplier")
    .values({
      name: "Refund supplier",
      companyId: f.companyId
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  const control = f.account("payable");
  await f.db
    .insertInto("account")
    .values({
      id: control,
      name: "AP",
      class: "Liability",
      incomeBalance: "Balance Sheet",
      companyGroupId: f.groupId,
      createdBy: "system"
    })
    .execute();
  await f.db
    .updateTable("accountDefault")
    .set({
      payablesAccount: control,
      supplierPaymentDiscountAccount: f.account("discount"),
      supplierWriteOffAccount: f.account("sales")
    })
    .where("companyId", "=", f.companyId)
    .execute();
  return { id: supplier.id, control };
}
async function memo(
  f: InvoicedCompany,
  isAR: boolean,
  partyId: string,
  amount: number,
  rate: number
) {
  const id = crypto.randomUUID();
  await f.db
    .insertInto("memo")
    .values({
      id,
      memoId: id,
      companyId: f.companyId,
      customerId: isAR ? partyId : null,
      supplierId: isAR ? null : partyId,
      direction: isAR ? "Credit" : "Debit",
      memoDate: "2026-09-07",
      currencyCode: "EUR",
      exchangeRate: rate,
      amount,
      createdBy: "system"
    })
    .execute();
  await postMemoTransaction(f.db, { ...f.args, memoId: id });
  return id;
}
for (const isAR of [true, false]) {
  test(`${
    isAR ? "AR" : "AP"
  } memo refund uses original carrying and cash FX, blocks memo void, then reverses`, async ({
    db
  }) => {
    const company = await createInvoicedCompany(db);
    const p = await party(company, isAR);
    const memoId = await memo(company, isAR, p.id, 55, 1.1);
    // A refund is dated on or after the memo it refunds.
    const paymentId = await company.payment({
      amount: 55,
      rate: 1.25,
      noApplication: true,
      paymentDate: "2026-09-07"
    });
    await db
      .updateTable("payment")
      .set({
        paymentType: isAR ? "Disbursement" : "Receipt",
        customerId: isAR ? p.id : null,
        supplierId: isAR ? null : p.id
      })
      .where("id", "=", paymentId)
      .where("companyId", "=", company.companyId)
      .execute();
    await db
      .insertInto("invoiceSettlement")
      .values({
        paymentId,
        targetMemoId: memoId,
        sourceAmount: 55,
        appliedAmount: 50,
        sourceExchangeRate: 1.25,
        targetExchangeRate: 1.1,
        appliedDate: "2026-09-07",
        companyId: company.companyId,
        createdBy: "system"
      })
      .execute();
    const changedControl = isAR
      ? company.account("bank")
      : company.account("changed-payable");
    if (!isAR) {
      await db
        .insertInto("account")
        .values({
          id: changedControl,
          name: "New AP default",
          class: "Liability",
          incomeBalance: "Balance Sheet",
          companyGroupId: company.groupId,
          createdBy: "system"
        })
        .execute();
    }
    await db
      .updateTable("accountDefault")
      .set(
        isAR
          ? { receivablesAccount: changedControl }
          : { payablesAccount: changedControl }
      )
      .where("companyId", "=", company.companyId)
      .execute();
    const posted = await postPaymentTransaction(db, {
      ...company.args,
      paymentId
    });
    const settlement = await db
      .selectFrom("invoiceSettlement")
      .select([
        "sourceAmount",
        "appliedAmount",
        "fxGainLossAmount",
        "targetMemoId",
        "sourcePaymentId"
      ])
      .where("paymentId", "=", paymentId)
      .executeTakeFirstOrThrow();
    expect(settlement).toEqual({
      sourceAmount: 55,
      appliedAmount: 50,
      fxGainLossAmount: isAR ? 6 : -6,
      targetMemoId: memoId,
      sourcePaymentId: null
    });
    const lines = await db
      .selectFrom("journalLine")
      .select(["accountId", "amount"])
      .where("journalId", "=", posted.journalId!)
      .execute();
    expect(lines.find((line) => line.accountId === p.control)?.amount).toEqual(
      50
    );
    expect(
      lines.find((line) => line.accountId === company.account("bank"))?.amount
    ).toEqual(isAR ? -44 : 44);
    const excessive = await company.payment({
      amount: 55,
      rate: 1.25,
      noApplication: true,
      paymentDate: "2026-09-07"
    });
    await db
      .updateTable("payment")
      .set({
        paymentType: isAR ? "Disbursement" : "Receipt",
        customerId: isAR ? p.id : null,
        supplierId: isAR ? null : p.id
      })
      .where("id", "=", excessive)
      .where("companyId", "=", company.companyId)
      .execute();
    await db
      .insertInto("invoiceSettlement")
      .values({
        paymentId: excessive,
        targetMemoId: memoId,
        sourceAmount: 55,
        appliedAmount: 50,
        sourceExchangeRate: 1.25,
        targetExchangeRate: 1.1,
        appliedDate: "2026-09-07",
        companyId: company.companyId,
        createdBy: "system"
      })
      .execute();
    await expect(
      postPaymentTransaction(db, { ...company.args, paymentId: excessive })
    ).rejects.toThrow("Application exceeds target balance");
    expect(
      (
        await db
          .selectFrom("payment")
          .select("status")
          .where("id", "=", excessive)
          .executeTakeFirstOrThrow()
      ).status
    ).toEqual("Draft");
    await expect(
      postMemoTransaction(db, { ...company.args, type: "void", memoId })
    ).rejects.toThrow("consumed memo");
    const reversed = await postPaymentTransaction(db, {
      ...company.args,
      type: "void",
      paymentId
    });
    const reversal = await db
      .selectFrom("journalLine")
      .select(["accountId", "amount"])
      .where("journalId", "=", reversed.journalId!)
      .execute();
    expect(
      reversal.find((line) => line.accountId === p.control)?.amount
    ).toEqual(-50);
    await postMemoTransaction(db, { ...company.args, type: "void", memoId });
  });
}

for (const isAR of [true, false]) {
  test(`${
    isAR ? "AR" : "AP"
  } final memo document cent posts when its carrying remainder is zero`, async ({
    db
  }) => {
    const company = await createInvoicedCompany(db);
    const p = await party(company, isAR);
    const memoId = await memo(company, isAR, p.id, 160.01, 16000);
    let invoiceId: string;
    if (isAR) {
      invoiceId = await company.invoice({ amount: 0.010000625, rate: 16000 });
    } else {
      invoiceId = crypto.randomUUID();
      const interaction = await db
        .insertInto("supplierInteraction")
        .values({ supplierId: p.id, companyId: company.companyId })
        .returning("id")
        .executeTakeFirstOrThrow();
      await db
        .insertInto("purchaseInvoice")
        .values({
          id: invoiceId,
          invoiceId,
          supplierId: p.id,
          supplierInteractionId: interaction.id,
          currencyCode: "EUR",
          exchangeRate: 16000,
          status: "Open",
          companyId: company.companyId,
          createdBy: "system"
        })
        .execute();
      await db
        .insertInto("purchaseInvoiceLine")
        .values({
          invoiceId,
          invoiceLineType: "G/L Account",
          quantity: 0.16001,
          supplierUnitPrice: 1000,
          exchangeRate: 16000,
          accountId: company.account("loss"),
          companyId: company.companyId,
          createdBy: "system"
        })
        .execute();
      const period = await db
        .selectFrom("accountingPeriod")
        .select("id")
        .where("companyId", "=", company.companyId)
        .executeTakeFirstOrThrow();
      const journal = await db
        .insertInto("journal")
        .values({
          journalEntryId: invoiceId,
          accountingPeriodId: period.id,
          companyId: company.companyId,
          sourceType: "Purchase Invoice",
          status: "Posted",
          postingDate: "2026-09-07",
          createdBy: "system"
        })
        .returning("id")
        .executeTakeFirstOrThrow();
      await db
        .insertInto("journalLine")
        .values(
          [
            { accountId: p.control, description: "Accounts Payable" },
            {
              accountId: company.account("loss"),
              description: "Invoice offset"
            }
          ].map((line) => ({
            ...line,
            amount: 0.01,
            quantity: 1,
            journalId: journal.id,
            documentId: invoiceId,
            documentType: "Invoice" as const,
            journalLineReference: invoiceId,
            companyId: company.companyId
          }))
        )
        .execute();
    }
    for (const [sourceAmount, appliedAmount] of [
      [160, 0.01],
      [0.01, 0]
    ] as Array<[number, number]>) {
      const paymentId = await company.payment({
        amount: 0,
        rate: 16000,
        noApplication: true,
        paymentDate: "2026-09-07"
      });
      if (!isAR) {
        await db
          .updateTable("payment")
          .set({
            paymentType: "Disbursement",
            customerId: null,
            supplierId: p.id
          })
          .where("id", "=", paymentId)
          .where("companyId", "=", company.companyId)
          .execute();
      }
      await db
        .insertInto("invoiceSettlement")
        .values({
          memoId,
          appliedViaPaymentId: paymentId,
          targetSalesInvoiceId: isAR ? invoiceId : null,
          targetPurchaseInvoiceId: isAR ? null : invoiceId,
          sourceAmount,
          appliedAmount,
          sourceExchangeRate: 16000,
          targetExchangeRate: 16000,
          appliedDate: "2026-09-07",
          companyId: company.companyId,
          createdBy: "system"
        })
        .execute();
      await postPaymentTransaction(db, { ...company.args, paymentId });
    }
    const rows = await db
      .selectFrom("invoiceSettlement")
      .select(["sourceAmount", "appliedAmount"])
      .where("memoId", "=", memoId)
      .execute();
    expect(
      rows.reduce((sum, row) => sum + Number(row.sourceAmount), 0)
    ).toEqual(160.01);
    expect(
      rows.reduce((sum, row) => sum + Number(row.appliedAmount), 0)
    ).toEqual(0.01);
  });
}

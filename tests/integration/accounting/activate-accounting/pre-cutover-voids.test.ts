// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Voids of documents dated before the accounting cutover, after the enable.
// An inventory document refuses its void. A payment, a memo or a sales
// invoice that booked only revenue and tax builds its posting again and
// negates it today, so the void nets the opening journal's lines for that
// document to zero.

import { createServiceContext } from "@carbon/api/service-fn.server";
import {
  getCutoverInventory,
  saveOpeningTrialBalance
} from "@carbon/database/accounting-cutover-reads";
import { GL_JOURNAL_STATUSES } from "@carbon/database/accounting-posting";
import {
  type AccountName,
  type UnbookedCompany,
  glBalance,
  moveBeforeCutover,
  pay,
  postServiceInvoice,
  receiveFiveParts,
  createUnbookedCompany
} from "@tests/helpers/accounting-activation";
import { USER, unwrap, seedBatch } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { getTestServiceRoleClient } from "@tests/helpers/supabase";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  postCharge,
  activateAccounting
} from "~/modules/accounting/accounting.service";
import * as inventory from "~/modules/inventory/inventory.server";
import { postReceipt } from "~/modules/inventory/inventory.service";
import {
  postMemo,
  postPayment,
  postSalesInvoice
} from "~/modules/invoicing/invoicing.service";
import { invokePosting } from "~/modules/shared/shared.service";

/** Sets the scrap default the fixture leaves empty, saves a trial balance
 *  that ties to Carbon's open items, and enables. */
async function enable(
  company: UnbookedCompany,
  lines: { account: AccountName; debit: number; credit: number }[]
) {
  await company.db
    .updateTable("accountDefault")
    .set({ scrapAccount: company.account("scrap") })
    .where("companyId", "=", company.companyId)
    .execute();
  const args = {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  };
  await saveOpeningTrialBalance(company.db, {
    ...args,
    userId: USER,
    lines: lines.map(({ account, debit, credit }) => ({
      accountId: company.account(account),
      debit,
      credit
    }))
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "activate-accounting",
      { ...args, confirmation: company.companyName },
      activateAccounting
    )
  );
}

/** A posted credit memo of `amount` for the customer. */
async function postCreditMemo(
  company: UnbookedCompany,
  amount: number
): Promise<string> {
  const memoId = `${company.prefix}-memo`;
  await company.db
    .insertInto("memo")
    .values({
      id: memoId,
      memoId: "CREDIT-1",
      companyId: company.companyId,
      customerId: company.customerId,
      direction: "Credit",
      memoDate: company.today,
      currencyCode: "USD",
      exchangeRate: 1,
      amount,
      createdBy: USER
    })
    .execute();
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-memo",
      { type: "post", memoId },
      postMemo
    )
  );
  return memoId;
}

/** A card charge of 100 from the card account to cost of goods, dated the
 *  day before the cutover and posted before the enable. A Posted charge
 *  refuses a date change, so it is dated there from the start. */
async function postCardCharge(company: UnbookedCompany): Promise<string> {
  const chargeId = `${company.prefix}-charge`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("charge")
      .values({
        id: chargeId,
        chargeId: "CHG-1",
        type: "Charge",
        status: "Draft",
        cardAccountId: company.account("card"),
        transactionDate: company.beforeCutover,
        currencyCode: "USD",
        exchangeRate: 1,
        amount: 100,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("chargeLine")
      .values({
        chargeId,
        accountId: company.account("cogs"),
        description: "Card expense",
        amount: 100,
        sequence: 0,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-charge",
      { type: "post", chargeId },
      postCharge
    )
  );
  return chargeId;
}

/** The sum of an account's lines in Posted and Reversed journals for one
 *  document. */
async function documentBalance(
  company: UnbookedCompany,
  account: AccountName,
  documentType: "Invoice" | "Payment" | "Memo",
  documentId: string
) {
  const row = await company.db
    .selectFrom("journalLine as line")
    .innerJoin("journal", (join) =>
      join
        .onRef("journal.id", "=", "line.journalId")
        .onRef("journal.companyId", "=", "line.companyId")
    )
    .select(sql<number>`coalesce(sum("line"."amount"), 0)`.as("balance"))
    .where("line.companyId", "=", company.companyId)
    .where("line.accountId", "=", company.account(account))
    .where("line.documentType", "=", documentType)
    .where("line.documentId", "=", documentId)
    .where("journal.status", "in", [...GL_JOURNAL_STATUSES])
    .executeTakeFirstOrThrow();
  return Number(row.balance);
}

test("a receipt dated before the cutover refuses its void after the enable", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await receiveFiveParts(company, { id: "po-1", unitPrice: 8 });
  const receipt = await db
    .selectFrom("receipt")
    .select("id")
    .where("companyId", "=", company.companyId)
    .executeTakeFirstOrThrow();
  await moveBeforeCutover(company);
  const [part] = await getCutoverInventory(db, {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  });
  expect(part).toMatchObject({ quantity: 5, unitCost: 8 });
  await enable(company, [
    { account: "inventory", debit: 40, credit: 0 },
    { account: "grni", debit: 0, credit: 40 }
  ]);

  const result = await invokePosting(
    handlesOf(company.ctx),
    "post-receipt",
    {
      type: "void",
      receiptId: receipt.id
    },
    postReceipt
  );
  expect(result.error?.message).toBe(
    "This document is from before your accounting cutover. Record a return or an inventory adjustment instead."
  );
  const after = await db
    .selectFrom("receipt")
    .select("status")
    .where("companyId", "=", company.companyId)
    .where("id", "=", receipt.id)
    .executeTakeFirstOrThrow();
  expect(after.status).toBe("Posted");
});

/** The sales invoice's status. */
async function invoiceStatus(company: UnbookedCompany, invoiceId: string) {
  return (
    await company.db
      .selectFrom("salesInvoice")
      .select("status")
      .where("companyId", "=", company.companyId)
      .where("id", "=", invoiceId)
      .executeTakeFirstOrThrow()
  ).status;
}

function voidSalesInvoice(company: UnbookedCompany, invoiceId: string) {
  return invokePosting(
    handlesOf(company.ctx),
    "post-sales-invoice",
    { type: "void", invoiceId },
    postSalesInvoice
  );
}

test("an unpaid sales invoice dated before the cutover voids against its opening line", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  const invoiceId = await postServiceInvoice(company);
  await moveBeforeCutover(company);
  await enable(company, [
    { account: "receivables", debit: 100, credit: 0 },
    { account: "retained-earnings", debit: 0, credit: 100 }
  ]);
  expect(
    await documentBalance(company, "receivables", "Invoice", invoiceId)
  ).toBeCloseTo(100, 6);

  unwrap(await voidSalesInvoice(company, invoiceId));

  expect(await invoiceStatus(company, invoiceId)).toBe("Voided");
  // Stamped with the moment of the void, not the date at midnight.
  const stamped = await db
    .selectFrom("salesInvoice")
    .select(
      sql<number>`abs(extract(epoch from now() - "updatedAt"))`.as("seconds")
    )
    .where("companyId", "=", company.companyId)
    .where("id", "=", invoiceId)
    .executeTakeFirstOrThrow();
  expect(Number(stamped.seconds)).toBeLessThan(60);
  // The void nets the opening receivable and takes the revenue back today,
  // as a credit memo would; Migration Clearing is untouched.
  expect(
    await documentBalance(company, "receivables", "Invoice", invoiceId)
  ).toBeCloseTo(0, 6);
  expect(await glBalance(company, "receivables")).toBeCloseTo(0, 6);
  // Natural-balance signed: a debit of 100 to Sales.
  expect(await glBalance(company, "sales")).toBeCloseTo(-100, 6);
  expect(await glBalance(company, "migration-clearing")).toBeCloseTo(0, 6);

  const period = await db
    .selectFrom("accountingPeriod")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("startDate", "<=", company.today)
    .where("endDate", ">=", company.today)
    .executeTakeFirstOrThrow();
  const voids = await db
    .selectFrom("journal")
    .select(["status", "postingDate", "accountingPeriodId"])
    .where("companyId", "=", company.companyId)
    .where("description", "=", "VOID Sales Invoice INV-1")
    .execute();
  expect(voids).toEqual([
    {
      status: "Posted",
      postingDate: company.today,
      accountingPeriodId: period.id
    }
  ]);
});

test("a sales invoice dated before the cutover refuses its void when its receivable moved since", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  const invoiceId = await postServiceInvoice(company);
  await moveBeforeCutover(company);
  await enable(company, [
    { account: "receivables", debit: 100, credit: 0 },
    { account: "retained-earnings", debit: 0, credit: 100 }
  ]);
  // Rebuilt today, the posting books its receivable on another account
  // than the opening line: voiding would leave 100 open on a void invoice.
  await db
    .updateTable("accountDefault")
    .set({ receivablesAccount: company.account("bank") })
    .where("companyId", "=", company.companyId)
    .execute();
  const before = await invoiceStatus(company, invoiceId);

  const result = await voidSalesInvoice(company, invoiceId);
  expect(result.error?.message).toBe(
    "This invoice is from before your accounting cutover, and its receivable no longer matches its lines. Issue a credit memo instead."
  );
  expect(await invoiceStatus(company, invoiceId)).toBe(before);
  expect(await glBalance(company, "receivables")).toBeCloseTo(100, 6);
});

test("a sales invoice dated before the cutover voids when its receivable moved away and back", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  const invoiceId = await postServiceInvoice(company);
  await moveBeforeCutover(company);
  await enable(company, [
    { account: "receivables", debit: 100, credit: 0 },
    { account: "retained-earnings", debit: 0, credit: 100 }
  ]);
  // After the cutover, a manual journal moves the invoice's receivable to
  // another account and back: that account nets to nothing.
  await seedBatch(company, async (trx) => {
    const journal = await trx
      .insertInto("journal")
      .values({
        journalEntryId: `${company.prefix}-JE-reclass`,
        companyId: company.companyId,
        description: "Reclass and back",
        postingDate: company.today,
        sourceType: "Manual",
        status: "Posted",
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("journalLine")
      .values(
        (
          [
            ["receivables", -100],
            ["filler", 100],
            ["filler", -100],
            ["receivables", 100]
          ] as const
        ).map(([account, amount], index) => ({
          journalId: journal.id,
          accountId: company.account(account),
          description: "Reclass",
          amount,
          documentType: "Invoice" as const,
          documentId: invoiceId,
          journalLineReference: `${company.prefix}-reclass-${index}`,
          companyId: company.companyId
        }))
      )
      .execute();
  });

  unwrap(await voidSalesInvoice(company, invoiceId));

  expect(await invoiceStatus(company, invoiceId)).toBe("Voided");
  expect(await glBalance(company, "receivables")).toBeCloseTo(0, 6);
  expect(await glBalance(company, "filler")).toBeCloseTo(0, 6);
});

for (const taxRows of ["kept", "gone"] as const) {
  test(`a taxed sales invoice dated before the cutover voids its tax and keeps its dimensions (tax rows ${taxRows})`, async ({
    db
  }) => {
    const company = await createUnbookedCompany(db);
    await db
      .insertInto("dimension")
      .values({
        name: "Customer",
        entityType: "Customer",
        companyGroupId: company.groupId,
        createdBy: USER
      })
      .execute();
    await db
      .updateTable("accountDefault")
      .set({ taxReceivedAccount: company.account("deferred-revenue") })
      .where("companyId", "=", company.companyId)
      .execute();
    const taxCodeId = `${company.prefix}-tax`;
    await db
      .insertInto("taxCode")
      .values({
        id: taxCodeId,
        name: taxCodeId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await db
      .insertInto("taxCodeComponent")
      .values({
        id: `${taxCodeId}-0`,
        taxCodeId,
        name: "Sales Tax",
        taxPercent: 0.1,
        recoverablePercent: 0,
        sequence: 1,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    // A service invoice of 100, taxed at 10%.
    const invoiceId = `${company.prefix}-invoice`;
    await seedBatch(company, async (trx) => {
      await trx
        .insertInto("salesInvoice")
        .values({
          id: invoiceId,
          invoiceId: "INV-1",
          customerId: company.customerId,
          currencyCode: "USD",
          exchangeRate: 1,
          status: "Draft",
          postingDate: company.today,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("salesInvoiceShipment")
        .values({
          id: invoiceId,
          shippingCost: 0,
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
      await trx
        .insertInto("salesInvoiceLine")
        .values({
          invoiceId,
          invoiceLineType: "Service",
          itemId: company.serviceId,
          quantity: 1,
          unitPrice: 100,
          taxPercent: 0.1,
          taxCodeId,
          exchangeRate: 1,
          unitOfMeasureCode: "EA",
          companyId: company.companyId,
          createdBy: USER
        })
        .execute();
    });
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-sales-invoice",
        { type: "post", invoiceId },
        postSalesInvoice
      )
    );
    await moveBeforeCutover(company);
    await enable(company, [
      { account: "receivables", debit: 110, credit: 0 },
      { account: "deferred-revenue", debit: 0, credit: 10 },
      { account: "retained-earnings", debit: 0, credit: 100 }
    ]);
    if (taxRows === "gone") {
      await db
        .deleteFrom("taxLedger")
        .where("companyId", "=", company.companyId)
        .where("documentId", "=", invoiceId)
        .execute();
    }

    unwrap(await voidSalesInvoice(company, invoiceId));

    expect(await invoiceStatus(company, invoiceId)).toBe("Voided");
    expect(await glBalance(company, "receivables")).toBeCloseTo(0, 6);
    expect(await glBalance(company, "deferred-revenue")).toBeCloseTo(0, 6);
    expect(await glBalance(company, "sales")).toBeCloseTo(-100, 6);

    // The tax ledger nets to nothing: the void negates the rows the
    // invoice kept, or writes its rebuilt tax negated when none are left.
    const tax = await db
      .selectFrom("taxLedger")
      .select(sql<number>`coalesce(sum("taxAmount"), 0)`.as("total"))
      .where("companyId", "=", company.companyId)
      .where("documentType", "=", "Sales Invoice")
      .where("documentId", "=", invoiceId)
      .executeTakeFirstOrThrow();
    expect(Number(tax.total)).toBeCloseTo(taxRows === "kept" ? 0 : -10, 6);

    // Every line of the void carries the invoice's customer.
    const voidLines = await db
      .selectFrom("journalLine as line")
      .innerJoin("journal", (join) =>
        join
          .onRef("journal.id", "=", "line.journalId")
          .onRef("journal.companyId", "=", "line.companyId")
      )
      .leftJoin("journalLineDimension as d", (join) =>
        join
          .onRef("d.journalLineId", "=", "line.id")
          .onRef("d.companyId", "=", "line.companyId")
      )
      .select(["line.description", "d.valueId"])
      .where("line.companyId", "=", company.companyId)
      .where("journal.description", "=", "VOID Sales Invoice INV-1")
      .execute();
    expect(voidLines.length).toBeGreaterThanOrEqual(3);
    for (const line of voidLines) {
      expect(line.valueId).toBe(company.customerId);
    }
  });
}

test("a sales invoice dated before the cutover that shipped stock refuses its void", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  await receiveFiveParts(company, { id: "po-1", unitPrice: 8 });
  const invoiceId = await postDirectPartInvoice(company);
  await moveBeforeCutover(company);
  await enable(company, [
    { account: "receivables", debit: 125, credit: 0 },
    { account: "grni", debit: 0, credit: 40 },
    { account: "retained-earnings", debit: 0, credit: 85 }
  ]);
  const before = await invoiceStatus(company, invoiceId);

  const result = await voidSalesInvoice(company, invoiceId);
  expect(result.error?.message).toBe(
    "This invoice is from before your accounting cutover and posted more than revenue and tax (stock, a rental, a service job, a schedule, a contract, a fixed asset, project billing or an intercompany receivable). Issue a credit memo instead."
  );
  expect(await invoiceStatus(company, invoiceId)).toBe(before);
  expect(await glBalance(company, "receivables")).toBeCloseTo(125, 6);

  // Its shipment refuses too, and the person reads why, not "Failed to
  // void shipment".
  const shipment = await db
    .selectFrom("shipment")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("sourceDocumentId", "=", invoiceId)
    .executeTakeFirstOrThrow();
  await db
    .updateTable("shipment")
    .set({ postingDate: company.beforeCutover })
    .where("companyId", "=", company.companyId)
    .where("id", "=", shipment.id)
    .execute();
  const client = getTestServiceRoleClient();
  const voided = await inventory.voidShipment(
    createServiceContext({
      actor: { type: "system", onBehalfOf: USER },
      company: { id: company.companyId, groupId: company.groupId },
      caller: client,
      system: () => client,
      pg: () => db,
      kv: () => {
        throw new Error("No operation here reads the cache");
      }
    }),
    { shipmentId: shipment.id }
  );
  expect(voided).toBeRefused({
    message:
      "This document is from before your accounting cutover. Record a return or an inventory adjustment instead."
  });
});

/** A posted sales invoice with no sales order, which ships its 5 parts at 25. */
async function postDirectPartInvoice(
  company: UnbookedCompany
): Promise<string> {
  const invoiceId = `${company.prefix}-direct-invoice`;
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("salesInvoice")
      .values({
        id: invoiceId,
        invoiceId: "INV-2",
        customerId: company.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        postingDate: company.today,
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceShipment")
      .values({
        id: invoiceId,
        shippingCost: 0,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceLine")
      .values({
        invoiceId,
        invoiceLineType: "Part",
        itemId: company.partId,
        methodType: "Pull from Inventory",
        quantity: 5,
        unitPrice: 25,
        exchangeRate: 1,
        unitOfMeasureCode: "EA",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-sales-invoice",
      { type: "post", invoiceId },
      postSalesInvoice
    )
  );
  return invoiceId;
}

test("a charge dated before the cutover refuses its void after the enable", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  const chargeId = await postCardCharge(company);
  await enable(company, [
    { account: "bank", debit: 100, credit: 0 },
    { account: "retained-earnings", debit: 0, credit: 100 }
  ]);
  const charge = async () =>
    db
      .selectFrom("charge as c")
      .innerJoin("journal", (join) =>
        join
          .onRef("journal.id", "=", "c.journalId")
          .onRef("journal.companyId", "=", "c.companyId")
      )
      .select(["c.status", "journal.status as journalStatus"])
      .where("c.companyId", "=", company.companyId)
      .where("c.id", "=", chargeId)
      .executeTakeFirstOrThrow();
  expect(await charge()).toEqual({
    status: "Posted",
    journalStatus: "Superseded"
  });

  const result = await invokePosting(
    handlesOf(company.ctx),
    "post-charge",
    { type: "void", chargeId },
    postCharge
  );
  expect(result.error?.message).toBe(
    "This charge is from before your accounting cutover. Record a journal entry to correct it instead."
  );
  expect(await charge()).toEqual({
    status: "Posted",
    journalStatus: "Superseded"
  });
  const voids = await db
    .selectFrom("journal")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("description", "=", "VOID Charge CHG-1")
    .execute();
  expect(voids).toEqual([]);
});

test("a payment and a memo dated before the cutover void against their opening lines", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  // Before the cutover: an invoice of 100; a payment of 50 that applies
  // 40 and leaves 10 on account; a credit memo of 30, unapplied.
  const invoiceId = await postServiceInvoice(company);
  const paymentId = await pay(company, {
    id: "pay-1",
    invoiceId,
    amount: 50,
    applied: 40
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-payment",
      { type: "post", paymentId },
      postPayment
    )
  );
  const memoId = await postCreditMemo(company, 30);
  await moveBeforeCutover(company);

  // Receivables open at the cutover: 100 − 40 − 10 − 30.
  await enable(company, [
    { account: "receivables", debit: 20, credit: 0 },
    { account: "bank", debit: 50, credit: 0 },
    { account: "retained-earnings", debit: 0, credit: 70 }
  ]);
  expect(await glBalance(company, "receivables")).toBeCloseTo(20, 6);
  expect(
    await documentBalance(company, "receivables", "Payment", paymentId)
  ).toBeCloseTo(-10, 6);
  expect(
    await documentBalance(company, "receivables", "Memo", memoId)
  ).toBeCloseTo(-30, 6);

  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-payment",
      { type: "void", paymentId },
      postPayment
    )
  );
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-memo",
      { type: "void", memoId },
      postMemo
    )
  );

  // The opening journal opened 2 receivables lines for the payment: its
  // 10 on account, and the 40 it settled on the invoice before the
  // cutover. The payment's void nets both to zero.
  const lines = await db
    .selectFrom("journalLine as line")
    .innerJoin("journal", (join) =>
      join
        .onRef("journal.id", "=", "line.journalId")
        .onRef("journal.companyId", "=", "line.companyId")
    )
    .select([
      "journal.sourceType",
      "journal.description as journalDescription",
      "line.amount",
      "line.description",
      "line.documentType",
      "line.documentId"
    ])
    .where("line.companyId", "=", company.companyId)
    .where("line.accountId", "=", company.account("receivables"))
    .where("journal.status", "in", [...GL_JOURNAL_STATUSES])
    .execute();
  const sum = (rows: typeof lines) =>
    rows.reduce((total, row) => total + Number(row.amount), 0);
  const paymentOpening = lines.filter(
    (row) =>
      row.sourceType === "Opening Balance" &&
      ((row.documentType === "Payment" && row.documentId === paymentId) ||
        (row.documentId === invoiceId &&
          row.description === "Accounts Receivable (settled before cutover)"))
  );
  expect(paymentOpening).toHaveLength(2);
  const paymentVoid = lines.filter(
    (row) => row.journalDescription === "VOID Payment PAY-1"
  );
  expect(sum(paymentOpening)).toBeCloseTo(-50, 6);
  expect(sum(paymentOpening) + sum(paymentVoid)).toBeCloseTo(0, 6);
  // The memo's opening line and its void net to zero.
  expect(
    await documentBalance(company, "receivables", "Memo", memoId)
  ).toBeCloseTo(0, 6);

  // The invoice is open in full again, cash is back to the trial
  // balance less the payment, and Migration Clearing is untouched.
  expect(await glBalance(company, "receivables")).toBeCloseTo(100, 6);
  expect(await glBalance(company, "bank")).toBeCloseTo(0, 6);
  expect(await glBalance(company, "migration-clearing")).toBeCloseTo(0, 6);

  // The voids post today, in the period that holds today, and never on
  // Migration Clearing.
  const period = await db
    .selectFrom("accountingPeriod")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where("startDate", "<=", company.today)
    .where("endDate", ">=", company.today)
    .executeTakeFirstOrThrow();
  const voids = await db
    .selectFrom("journal")
    .select(["id", "status", "postingDate", "accountingPeriodId"])
    .where("companyId", "=", company.companyId)
    .where("description", "in", ["VOID Payment PAY-1", "VOID Memo CREDIT-1"])
    .execute();
  expect(voids).toHaveLength(2);
  for (const journal of voids) {
    expect(journal).toMatchObject({
      status: "Posted",
      postingDate: company.today,
      accountingPeriodId: period.id
    });
  }
  const clearing = await db
    .selectFrom("journalLine")
    .select("id")
    .where("companyId", "=", company.companyId)
    .where(
      "journalId",
      "in",
      voids.map((journal) => journal.id)
    )
    .where("accountId", "=", company.account("migration-clearing"))
    .execute();
  expect(clearing).toEqual([]);
});

test("a sales invoice paid in full before the cutover is paid again once that payment is voided", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  const invoiceId = await postServiceInvoice(company);
  const post = async (type: "post" | "void", paymentId: string) =>
    unwrap(
      await invokePosting(
        handlesOf(company.ctx),
        "post-payment",
        { type, paymentId },
        postPayment
      )
    );
  const returned = await pay(company, {
    id: "returned",
    invoiceId,
    amount: 100
  });
  await post("post", returned);
  await moveBeforeCutover(company);
  await enable(company, [
    { account: "bank", debit: 100, credit: 0 },
    { account: "retained-earnings", debit: 0, credit: 100 }
  ]);
  await post("void", returned);
  expect(await glBalance(company, "receivables")).toBeCloseTo(100, 6);

  await post(
    "post",
    await pay(company, { id: "again", invoiceId, amount: 100 })
  );

  expect(await glBalance(company, "receivables")).toBeCloseTo(0, 6);
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The cutover reads (@carbon/database/accounting-cutover-reads) against the
// live database: a company with no cutover posts real documents, and the
// reads report what is open at a cutover date after them.

import { journalReference } from "@carbon/database";
import {
  cutoverDateReason,
  getActivationReadiness,
  getCutoverInventory,
  getCutoverOpenItems,
  getMigrationClearing,
  saveOpeningTrialBalance
} from "@carbon/database/accounting-cutover-reads";
import { REIMBURSEMENT_PAYABLE_POSTING_DESCRIPTION } from "@carbon/database/accounting-posting";
import { datetime } from "@carbon/utils/datetime";
import {
  createUnbookedCompany,
  insertEmployee,
  payOutReimbursement,
  postReimbursementOf
} from "@tests/helpers/accounting-activation";
import {
  TIME_ZONE,
  unwrap,
  USER,
  seed,
  seedBatch
} from "@tests/helpers/company";
import type { Db } from "@tests/helpers/database";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import {
  postReceipt,
  postShipment
} from "~/modules/inventory/inventory.service";
import {
  postPayment,
  postPurchaseInvoice,
  postSalesInvoice
} from "~/modules/invoicing/invoicing.service";
import { invokePosting, invokeCreate } from "~/modules/shared/shared.service";

type Fixture = Awaited<ReturnType<typeof createCutoverReads>>;

/** A company whose every document is dated today, before its cutover. */
async function createCutoverReads(db: Db) {
  const company = await createUnbookedCompany(db);
  return {
    ...company,
    cutoverDate: datetime.today(TIME_ZONE).add({ days: 1 }).toString()
  };
}

/** Receives 10 parts at 10 on a purchase order; returns the PO line id. */
async function receiveTenParts(f: Fixture): Promise<string> {
  const purchaseOrderId = `${f.prefix}-po`;
  const purchaseOrderLine = await seedBatch(f, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: f.supplierId, companyId: f.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseOrder")
      .values({
        id: purchaseOrderId,
        purchaseOrderId: "PO-1",
        supplierId: f.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "To Receive and Invoice",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseOrderDelivery")
      .values({
        id: purchaseOrderId,
        locationId: f.locationId,
        companyId: f.companyId
      })
      .execute();
    return trx
      .insertInto("purchaseOrderLine")
      .values({
        purchaseOrderId,
        purchaseOrderLineType: "Part",
        itemId: f.partId,
        purchaseQuantity: 10,
        supplierUnitPrice: 10,
        exchangeRate: 1,
        conversionFactor: 1,
        inventoryUnitOfMeasureCode: "EA",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
  });
  const receipt = unwrap(
    await invokeCreate(handlesOf(f.ctx), {
      type: "receiptFromPurchaseOrder",
      purchaseOrderId,
      locationId: f.locationId
    })
  );
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-receipt",
      { type: "post", receiptId: receipt.id },
      postReceipt
    )
  );
  return purchaseOrderLine.id;
}

/** Invoices 4 of the 10 received parts at 10; returns the invoice id. */
async function invoiceFourParts(
  f: Fixture,
  purchaseOrderLineId: string
): Promise<string> {
  const invoiceId = `${f.prefix}-purchase-invoice`;
  await seedBatch(f, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: f.supplierId, companyId: f.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseInvoice")
      .values({
        id: invoiceId,
        invoiceId: "PI-1",
        supplierId: f.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseInvoiceDelivery")
      .values({ id: invoiceId, companyId: f.companyId })
      .execute();
    await trx
      .insertInto("purchaseInvoiceLine")
      .values({
        invoiceId,
        invoiceLineType: "Part",
        itemId: f.partId,
        purchaseOrderId: `${f.prefix}-po`,
        purchaseOrderLineId,
        quantity: 4,
        supplierUnitPrice: 10,
        exchangeRate: 1,
        conversionFactor: 1,
        inventoryUnitOfMeasureCode: "EA",
        purchaseUnitOfMeasureCode: "EA",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-purchase-invoice",
      { type: "post", invoiceId },
      postPurchaseInvoice
    )
  );
  return invoiceId;
}

/** Ships 4 parts on a sales order. */
async function shipFourParts(f: Fixture) {
  const salesOrderId = `${f.prefix}-so`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("salesOrder")
      .values({
        id: salesOrderId,
        salesOrderId: "SO-1",
        customerId: f.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesOrderShipment")
      .values({ id: salesOrderId, companyId: f.companyId })
      .execute();
    await trx
      .insertInto("salesOrderLine")
      .values({
        salesOrderId,
        salesOrderLineType: "Part",
        itemId: f.partId,
        saleQuantity: 4,
        unitPrice: 25,
        methodType: "Pull from Inventory",
        unitOfMeasureCode: "EA",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  const shipment = unwrap(
    await invokeCreate(handlesOf(f.ctx), {
      type: "shipmentFromSalesOrder",
      salesOrderId,
      locationId: f.locationId
    })
  );
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-shipment",
      { type: "post", shipmentId: shipment.id },
      postShipment
    )
  );
}

/** A sales invoice with one service line of 100, Draft or posted. */
async function serviceInvoice(
  f: Fixture,
  { id, post }: { id: string; post: boolean }
): Promise<string> {
  const invoiceId = `${f.prefix}-${id}`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("salesInvoice")
      .values({
        id: invoiceId,
        invoiceId: id.toUpperCase(),
        customerId: f.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        postingDate: f.today,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceShipment")
      .values({
        id: invoiceId,
        shippingCost: 0,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesInvoiceLine")
      .values({
        invoiceId,
        invoiceLineType: "Service",
        itemId: f.serviceId,
        quantity: 1,
        unitPrice: 100,
        exchangeRate: 1,
        unitOfMeasureCode: "EA",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  if (post)
    unwrap(
      await invokePosting(
        handlesOf(f.ctx),
        "post-sales-invoice",
        { type: "post", invoiceId },
        postSalesInvoice
      )
    );
  return invoiceId;
}

/** The customer pays 40 of the invoice. */
async function payForty(f: Fixture, invoiceId: string) {
  await pay(f, invoiceId, { total: 40, applied: 40 });
}

/** The customer pays `total`, `applied` of it against the invoice; returns the payment id. */
async function pay(
  f: Fixture,
  invoiceId: string,
  { total, applied }: { total: number; applied: number }
): Promise<string> {
  const paymentId = `${f.prefix}-payment`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("payment")
      .values({
        id: paymentId,
        paymentId: "PAY-1",
        paymentType: "Receipt",
        customerId: f.customerId,
        paymentDate: f.today,
        postingDate: f.today,
        currencyCode: "USD",
        totalAmount: total,
        exchangeRate: 1,
        bankAccount: f.account("bank"),
        status: "Draft",
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("invoiceSettlement")
      .values({
        paymentId,
        targetSalesInvoiceId: invoiceId,
        sourceAmount: applied,
        appliedAmount: applied,
        sourceExchangeRate: 1,
        targetExchangeRate: 1,
        appliedDate: f.today,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-payment",
      { type: "post", paymentId },
      postPayment
    )
  );
  return paymentId;
}

/**
 * Turns a posted payment into a legacy one, as the accounting reset left
 * every payment posted before it: the payment stays Posted with no journal.
 */
async function dropPaymentJournal(f: Fixture, paymentId: string) {
  await seed(f, async (trx) => {
    const payment = await trx
      .selectFrom("payment")
      .select("journalId")
      .where("id", "=", paymentId)
      .where("companyId", "=", f.companyId)
      .executeTakeFirstOrThrow();
    if (!payment.journalId) throw new Error("The payment has no journal");
    await trx
      .updateTable("payment")
      .set({ journalId: null })
      .where("id", "=", paymentId)
      .where("companyId", "=", f.companyId)
      .execute();
    await trx
      .deleteFrom("journalLineDimension")
      .where("companyId", "=", f.companyId)
      .where("journalLineId", "in", (eb) =>
        eb
          .selectFrom("journalLine")
          .select("id")
          .where("journalId", "=", payment.journalId)
      )
      .execute();
    await trx
      .deleteFrom("journalLine")
      .where("journalId", "=", payment.journalId)
      .where("companyId", "=", f.companyId)
      .execute();
    await trx
      .deleteFrom("journal")
      .where("id", "=", payment.journalId)
      .where("companyId", "=", f.companyId)
      .execute();
  });
}

describe("cutoverDateReason", () => {
  const timeZone = "UTC";
  const today = datetime.today(timeZone);
  const firstOfMonth = today.set({ day: 1 });

  test("accepts the first day of the current period", () => {
    expect(cutoverDateReason(firstOfMonth.toString(), timeZone)).toBeNull();
  });

  test("accepts the first day of a period three periods back", () => {
    expect(
      cutoverDateReason(
        firstOfMonth.subtract({ months: 3 }).toString(),
        timeZone
      )
    ).toBeNull();
  });

  test("refuses a date four periods back", () => {
    expect(
      cutoverDateReason(
        firstOfMonth.subtract({ months: 4 }).toString(),
        timeZone
      )
    ).toBe("cutover-date-too-far-back");
  });

  test("refuses a date that is not the first day of a period", () => {
    expect(
      cutoverDateReason(
        firstOfMonth.subtract({ months: 1 }).add({ days: 1 }).toString(),
        timeZone
      )
    ).toBe("cutover-date-not-period-start");
  });

  test("refuses a date that is not a date", () => {
    expect(cutoverDateReason("2026-02-30", timeZone)).toBe(
      "cutover-date-invalid"
    );
  });

  test("refuses a date after today", () => {
    expect(
      cutoverDateReason(firstOfMonth.add({ months: 1 }).toString(), timeZone)
    ).toBe("cutover-date-after-today");
  });
});

test("readiness flags a Draft invoice dated before the cutover and an empty Migration Clearing default", async ({
  db
}) => {
  const cutoverReads = await createCutoverReads(db);
  await db
    .updateTable("accountDefault")
    .set({ migrationClearingAccount: null })
    .where("companyId", "=", cutoverReads.companyId)
    .execute();
  await db
    .deleteFrom("fiscalYearSettings")
    .where("companyId", "=", cutoverReads.companyId)
    .execute();
  const draftId = await serviceInvoice(cutoverReads, {
    id: "inv-draft",
    post: false
  });

  const { checks, passed } = await getActivationReadiness(cutoverReads.db, {
    companyId: cutoverReads.companyId,
    cutoverDate: cutoverReads.cutoverDate
  });
  const check = (key: string) => checks.find((c) => c.key === key)!;

  expect(passed).toBe(false);
  expect(check("pending-documents")).toMatchObject({
    passed: false,
    count: 1,
    items: [
      {
        type: "Sales Invoice",
        id: draftId,
        readableId: "INV-DRAFT",
        status: "Draft"
      }
    ]
  });
  expect(check("account-defaults").passed).toBe(false);
  expect(check("account-defaults").items.map((item) => item.id)).toContain(
    "migrationClearingAccount"
  );
  // No journals yet, so L is now and the company has no jobs.
  expect(check("legacy-jobs").passed).toBe(true);
  expect(check("opening-balance").passed).toBe(true);
  expect(check("fiscal-settings")).toMatchObject({
    passed: false,
    reasons: ["no-fiscal-year-settings"]
  });
  // Tomorrow is after today, and not the first of a month unless today
  // is the last.
  expect(check("cutover-date").passed).toBe(false);
  expect(check("cutover-date").reasons).toHaveLength(1);
});

test("open items, inventory and Migration Clearing at the cutover", async ({
  db
}) => {
  const cutoverReads = await createCutoverReads(db);
  const purchaseOrderLineId = await receiveTenParts(cutoverReads);
  const purchaseInvoiceId = await invoiceFourParts(
    cutoverReads,
    purchaseOrderLineId
  );
  await shipFourParts(cutoverReads);
  // A job return of 2 at 50: a positive "Job Consumption" cost row, which
  // `calculateCOGS` never relieves (`isCostLayer`). Read as a layer, it
  // would value the newest 2 of the 6 on hand at 50.
  await cutoverReads.db
    .insertInto("costLedger")
    .values({
      companyId: cutoverReads.companyId,
      itemId: cutoverReads.partId,
      itemLedgerType: "Consumption",
      costLedgerType: "Direct Cost",
      documentType: "Job Consumption",
      documentId: `${cutoverReads.prefix}-job`,
      quantity: 2,
      cost: 100,
      remainingQuantity: 0,
      postingDate: cutoverReads.today
    })
    .execute();
  const invoiceId = await serviceInvoice(cutoverReads, {
    id: "inv-1",
    post: true
  });
  await payForty(cutoverReads, invoiceId);

  const args = {
    companyId: cutoverReads.companyId,
    cutoverDate: cutoverReads.cutoverDate
  };

  // The invoice of 100 with 40 paid before the cutover keeps its
  // original amount and the settled part. Of the 10 received, 4 are
  // invoiced: the received line carries all 10, the cleared part sits on
  // the purchase invoice's reference with its quantity.
  const items = await getCutoverOpenItems(cutoverReads.db, args);
  expect(items).toHaveLength(3);
  expect(items).toContainEqual({
    openItemType: "Receivable",
    accountId: cutoverReads.account("receivables"),
    accountClass: "Asset",
    amount: 60,
    originalAmount: 100,
    settledBeforeCutover: 40,
    documentType: "Invoice",
    documentId: invoiceId,
    documentLineReference: null,
    description: "Accounts Receivable",
    reference: expect.any(String),
    partyName: expect.any(String)
  });
  expect(items).toContainEqual({
    openItemType: "Received Not Invoiced",
    accountId: cutoverReads.account("grni"),
    accountClass: "Liability",
    amount: 60,
    originalAmount: 100,
    settledBeforeCutover: 40,
    documentType: null,
    documentId: null,
    documentLineReference: journalReference.to.receipt(purchaseOrderLineId),
    description: "Goods Received Not Invoiced",
    quantity: 10,
    settled: {
      documentLineReference:
        journalReference.to.purchaseInvoice(purchaseOrderLineId),
      description: "GR/IR Clearing",
      quantity: 4
    }
  });
  expect(items).toContainEqual({
    openItemType: "Payable",
    accountId: cutoverReads.account("payables"),
    accountClass: "Liability",
    amount: 40,
    originalAmount: 40,
    settledBeforeCutover: 0,
    documentType: "Invoice",
    documentId: purchaseInvoiceId,
    documentLineReference: null,
    description: "Accounts Payable",
    reference: expect.any(String),
    partyName: expect.any(String)
  });

  // 10 received, 4 shipped: 6 on hand at the receipt's layer cost; the
  // job return is not a layer.
  const inventory = await getCutoverInventory(cutoverReads.db, args);
  expect(inventory).toEqual([
    {
      itemId: cutoverReads.partId,
      readableId: `${cutoverReads.prefix}-PART`,
      name: "Bracket",
      quantity: 6,
      unitCost: 10,
      layerUnitCost: 10,
      costOverridden: false,
      costingMethod: "FIFO",
      inventoryAccountId: cutoverReads.account("inventory")
    }
  ]);

  // A trial balance that agrees with Carbon on every control account.
  await saveOpeningTrialBalance(cutoverReads.db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: cutoverReads.account("receivables"), debit: 60, credit: 0 },
      { accountId: cutoverReads.account("inventory"), debit: 60, credit: 0 },
      { accountId: cutoverReads.account("bank"), debit: 40, credit: 0 },
      { accountId: cutoverReads.account("grni"), debit: 0, credit: 60 },
      { accountId: cutoverReads.account("payables"), debit: 0, credit: 40 },
      {
        accountId: cutoverReads.account("retained-earnings"),
        debit: 0,
        credit: 60
      }
    ]
  });
  const clearing = await getMigrationClearing(cutoverReads.db, args);
  expect(clearing.total).toBe(0);
  for (const row of clearing.rows) {
    expect({
      accountId: row.accountId,
      difference: row.difference
    }).toEqual({ accountId: row.accountId, difference: 0 });
  }
  expect(
    clearing.rows.find(
      (row) => row.accountId === cutoverReads.account("receivables")
    )
  ).toEqual({
    accountId: cutoverReads.account("receivables"),
    trialBalance: 60,
    carbon: 60,
    difference: 0
  });

  // Saving again replaces the Draft's lines; one Draft journal, dated the
  // day before the cutover, with no period.
  await saveOpeningTrialBalance(cutoverReads.db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: cutoverReads.account("receivables"), debit: 65, credit: 0 },
      { accountId: cutoverReads.account("inventory"), debit: 60, credit: 0 },
      { accountId: cutoverReads.account("bank"), debit: 40, credit: 0 },
      { accountId: cutoverReads.account("grni"), debit: 0, credit: 60 },
      { accountId: cutoverReads.account("payables"), debit: 0, credit: 40 },
      {
        accountId: cutoverReads.account("retained-earnings"),
        debit: 0,
        credit: 65
      }
    ]
  });
  const drafts = await cutoverReads.db
    .selectFrom("journal")
    .select(["id", "postingDate", "accountingPeriodId"])
    .where("companyId", "=", cutoverReads.companyId)
    .where("status", "=", "Draft")
    .where("sourceType", "=", "Opening Balance")
    .execute();
  expect(drafts).toEqual([
    {
      id: drafts[0]!.id,
      postingDate: cutoverReads.today,
      accountingPeriodId: null
    }
  ]);
  const changed = await getMigrationClearing(cutoverReads.db, args);
  expect(
    changed.rows.find(
      (row) => row.accountId === cutoverReads.account("receivables")
    )?.difference
  ).toBe(5);
  // The difference stays on Migration Clearing.
  expect(changed.total).toBe(5);
});

test("a legacy payment's unapplied cash opens on account, as its journal would have booked it", async ({
  db
}) => {
  const cutoverReads = await createCutoverReads(db);
  const invoiceId = await serviceInvoice(cutoverReads, {
    id: "inv-1",
    post: true
  });
  // 50 received, 40 applied to the invoice of 100: 10 on account.
  const paymentId = await pay(cutoverReads, invoiceId, {
    total: 50,
    applied: 40
  });
  const args = {
    companyId: cutoverReads.companyId,
    cutoverDate: cutoverReads.cutoverDate
  };
  const onAccount = {
    openItemType: "Unapplied Credit",
    accountId: cutoverReads.account("receivables"),
    accountClass: "Asset",
    // A credit on receivables.
    amount: -10,
    originalAmount: -10,
    settledBeforeCutover: 0,
    documentType: "Payment",
    documentId: paymentId,
    documentLineReference: null,
    description: "Accounts Receivable (on-account credit)"
  };

  // With its journal: the on-account line the journal wrote.
  const journaled = await getCutoverOpenItems(cutoverReads.db, args);
  expect(journaled).toContainEqual(onAccount);

  // Without it: the same number, from the payment and its settlement.
  await dropPaymentJournal(cutoverReads, paymentId);
  const legacy = await getCutoverOpenItems(cutoverReads.db, args);
  expect(legacy).toContainEqual(onAccount);
  expect(legacy).toHaveLength(journaled.length);
  expect(legacy.find((item) => item.documentId === invoiceId)).toMatchObject({
    amount: 60,
    settledBeforeCutover: 40
  });
});

test("a reimbursement partly paid out before the cutover opens on its payable account", async ({
  db
}) => {
  const cutoverReads = await createCutoverReads(db);
  await cutoverReads.db
    .updateTable("accountDefault")
    .set({
      employeeReimbursementsPayableAccount:
        cutoverReads.account("employee-payable")
    })
    .where("companyId", "=", cutoverReads.companyId)
    .execute();
  const employeeId = await insertEmployee(cutoverReads);
  const reimbursement = (id: string, amount: number) =>
    postReimbursementOf(cutoverReads, {
      id,
      employeeId,
      amount,
      expenseAccountId: cutoverReads.account("cogs")
    });
  const payOut = (id: string, reimbursementId: string, amount: number) =>
    payOutReimbursement(cutoverReads, {
      id,
      employeeId,
      reimbursementId,
      amount,
      bankAccountId: cutoverReads.account("bank")
    });

  // 100 owed, 40 paid out: 60 open. 30 owed and paid out in full: not
  // open.
  const openId = await reimbursement("re-1", 100);
  await payOut("payout-1", openId, 40);
  const paidId = await reimbursement("re-2", 30);
  await payOut("payout-2", paidId, 30);

  const args = {
    companyId: cutoverReads.companyId,
    cutoverDate: cutoverReads.cutoverDate
  };
  const items = await getCutoverOpenItems(cutoverReads.db, args);
  expect(items).toEqual([
    {
      openItemType: "Reimbursement",
      accountId: cutoverReads.account("employee-payable"),
      accountClass: "Liability",
      amount: 60,
      originalAmount: 100,
      settledBeforeCutover: 40,
      documentType: "Reimbursement",
      documentId: openId,
      documentLineReference: null,
      // The description the payout's control lookup matches.
      description: REIMBURSEMENT_PAYABLE_POSTING_DESCRIPTION
    }
  ]);

  // The payable is a control account: the trial balance asserts it, and
  // Migration Clearing compares the assertion with the open item.
  await saveOpeningTrialBalance(cutoverReads.db, {
    ...args,
    userId: USER,
    lines: [
      {
        accountId: cutoverReads.account("employee-payable"),
        debit: 0,
        credit: 60
      },
      {
        accountId: cutoverReads.account("retained-earnings"),
        debit: 60,
        credit: 0
      }
    ]
  });
  const clearing = await getMigrationClearing(cutoverReads.db, args);
  expect(clearing.controlAccountIds).toContain(
    cutoverReads.account("employee-payable")
  );
  expect(
    clearing.rows.find(
      (row) => row.accountId === cutoverReads.account("employee-payable")
    )
  ).toEqual({
    accountId: cutoverReads.account("employee-payable"),
    trialBalance: -60,
    carbon: -60,
    difference: 0
  });
  expect(clearing.total).toBe(0);
});

test("readiness lets the Projects and Field Service defaults stay empty, but not name an inactive account", async ({
  db
}) => {
  const cutoverReads = await createCutoverReads(db);
  const args = {
    companyId: cutoverReads.companyId,
    cutoverDate: cutoverReads.cutoverDate
  };
  const featureDefaults = [
    "projectWorkInProgressAccount",
    "projectExpenseAccount",
    "warrantyExpenseAccount",
    "contractLossProvisionAccount"
  ];
  const listed = async () => {
    const { checks } = await getActivationReadiness(cutoverReads.db, args);
    return checks
      .find((c) => c.key === "account-defaults")!
      .items.map((item) => item.id);
  };
  await cutoverReads.db
    .updateTable("accountDefault")
    .set(Object.fromEntries(featureDefaults.map((column) => [column, null])))
    .where("companyId", "=", cutoverReads.companyId)
    .execute();
  const empty = await listed();
  for (const column of featureDefaults) {
    expect(empty).not.toContain(column);
  }

  // A set one must still name an active account.
  const inactive = await cutoverReads.db
    .insertInto("account")
    .values({
      id: `${cutoverReads.prefix}-inactive`,
      number: "9999",
      name: "Inactive",
      class: "Asset",
      incomeBalance: "Balance Sheet",
      active: false,
      companyGroupId: cutoverReads.groupId,
      createdBy: "system"
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await cutoverReads.db
    .updateTable("accountDefault")
    .set({ projectWorkInProgressAccount: inactive.id })
    .where("companyId", "=", cutoverReads.companyId)
    .execute();
  expect(await listed()).toContain("projectWorkInProgressAccount");
});

test("readiness rejects active groups for required, fallback and feature defaults", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  const costs = company.account("cogs");
  await db
    .updateTable("account")
    .set({ isGroup: true })
    .where("companyGroupId", "=", company.groupId)
    .where("id", "=", costs)
    .execute();
  await db
    .updateTable("accountDefault")
    .set({ scrapAccount: costs, warrantyExpenseAccount: costs })
    .where("companyId", "=", company.companyId)
    .execute();

  const { checks, passed } = await getActivationReadiness(db, company);
  const check = checks.find((c) => c.key === "account-defaults")!;
  expect(passed).toBe(false);
  expect(check.reasons).toEqual(["group-account"]);
  expect(
    Object.fromEntries(check.items.map(({ id, status }) => [id, status]))
  ).toEqual({
    costOfGoodsSoldAccount: "group-account",
    scrapAccount: "group-account",
    warrantyExpenseAccount: "group-account"
  });
});

test("readiness flags Sales and Shipping Revenue on the wrong class or the same account", async ({
  db
}) => {
  const company = await createCutoverReads(db);
  const check = async (
    salesAccount: string,
    salesShippingRevenueAccount: string
  ) => {
    await db
      .updateTable("accountDefault")
      .set({ salesAccount, salesShippingRevenueAccount })
      .where("companyId", "=", company.companyId)
      .execute();
    const { checks } = await getActivationReadiness(db, company);
    return checks.find((c) => c.key === "account-defaults")!;
  };
  const wrong = await check(
    company.account("cogs"),
    company.account("inventory")
  );
  expect(
    Object.fromEntries(wrong.items.map(({ id, status }) => [id, status]))
  ).toMatchObject({
    salesAccount: "invalid-sales-account",
    salesShippingRevenueAccount: "invalid-shipping-revenue-account"
  });
  const sales = company.account("sales");
  const shared = await check(sales, sales);
  expect(shared.reasons).toEqual(["shipping-same-as-sales"]);
});

test("readiness identifies each incompatible bank default even when they share an active Asset", async ({
  db
}) => {
  const company = await createCutoverReads(db);
  await db
    .updateTable("accountDefault")
    .set({
      bankCashAccount: company.account("inventory"),
      bankForeignCurrencyAccount: company.account("inventory")
    })
    .where("companyId", "=", company.companyId)
    .execute();
  const { checks } = await getActivationReadiness(db, company);
  const check = checks.find((c) => c.key === "account-defaults")!;
  expect(check.reasons).toEqual(["invalid-bank-account"]);
  expect(
    check.items
      .filter((item) => item.status === "invalid-bank-account")
      .map((item) => item.id)
  ).toEqual(["bankCashAccount", "bankForeignCurrencyAccount"]);
});

test("readiness refuses a Migration Clearing default that is not an Equity posting account", async ({
  db
}) => {
  const cutoverReads = await createCutoverReads(db);
  const args = {
    companyId: cutoverReads.companyId,
    cutoverDate: cutoverReads.cutoverDate
  };
  const setClearing = (accountId: string) =>
    cutoverReads.db
      .updateTable("accountDefault")
      .set({ migrationClearingAccount: accountId })
      .where("companyId", "=", cutoverReads.companyId)
      .execute();
  const clearingItem = async () => {
    const { checks } = await getActivationReadiness(cutoverReads.db, args);
    const check = checks.find((c) => c.key === "account-defaults")!;
    return {
      detail: check.detail,
      reasons: check.reasons,
      item: check.items.find((i) => i.id === "migrationClearingAccount")
    };
  };

  // An asset account.
  await setClearing(cutoverReads.account("filler"));
  const asset = await clearingItem();
  expect(asset.item?.status).toBe("migration-clearing-wrong-kind");
  expect(asset.reasons).toEqual(["migration-clearing-wrong-kind"]);

  // An Equity group cannot take postings either.
  await db
    .updateTable("account")
    .set({ isGroup: true })
    .where("companyGroupId", "=", cutoverReads.groupId)
    .where("id", "=", cutoverReads.account("migration-clearing"))
    .execute();
  await setClearing(cutoverReads.account("migration-clearing"));
  expect((await clearingItem()).reasons).toEqual([
    "migration-clearing-wrong-kind"
  ]);

  // An Equity account passes.
  await setClearing(cutoverReads.account("retained-earnings"));
  expect((await clearingItem()).item).toBeUndefined();
});

test("readiness blocks only the open jobs that took cost before Carbon recorded it", async ({
  db
}) => {
  const cutoverReads = await createCutoverReads(db);
  const assemblyId = `${cutoverReads.prefix}-assembly`;
  const processId = `${cutoverReads.prefix}-process`;
  const job = (name: string) => `${cutoverReads.prefix}-${name}`;
  await seed(cutoverReads, async (trx) => {
    await trx
      .insertInto("item")
      .values({
        id: assemblyId,
        readableId: `${cutoverReads.prefix}-ASSY`,
        name: "Assembly",
        type: "Part",
        itemTrackingType: "Inventory",
        replenishmentSystem: "Make",
        companyId: cutoverReads.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("process")
      .values({
        id: processId,
        name: "Assemble",
        defaultStandardFactor: "Hours/Piece",
        companyId: cutoverReads.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("job")
      .values(
        (
          [
            ["draft", "J-DRAFT", "Draft"],
            ["planned", "J-PLANNED", "Planned"],
            ["issued", "J-ISSUED", "In Progress"],
            ["timed", "J-TIMED", "In Progress"],
            ["done", "J-DONE", "Completed"]
          ] as const
        ).map(([name, jobId, status]) => ({
          id: job(name),
          jobId,
          status,
          itemId: assemblyId,
          quantity: 1,
          unitOfMeasureCode: "EA",
          locationId: cutoverReads.locationId,
          companyId: cutoverReads.companyId,
          createdBy: USER
        }))
      )
      .execute();
  });

  // A material issue to J-ISSUED and to the completed J-DONE, and a time
  // entry on J-TIMED, all before the company's first journal.
  await cutoverReads.db
    .insertInto("itemLedger")
    .values(
      [job("issued"), job("done")].map((documentId) => ({
        entryType: "Consumption" as const,
        documentType: "Job Consumption" as const,
        documentId,
        itemId: cutoverReads.partId,
        quantity: -1,
        locationId: cutoverReads.locationId,
        postingDate: cutoverReads.today,
        companyId: cutoverReads.companyId,
        createdBy: USER
      }))
    )
    .execute();
  const timedMethod = await cutoverReads.db
    .selectFrom("jobMakeMethod")
    .select("id")
    .where("jobId", "=", job("timed"))
    .where("companyId", "=", cutoverReads.companyId)
    .executeTakeFirstOrThrow();
  const operation = await cutoverReads.db
    .insertInto("jobOperation")
    .values({
      jobId: job("timed"),
      jobMakeMethodId: timedMethod.id,
      processId,
      description: "Assemble",
      companyId: cutoverReads.companyId,
      createdBy: USER
    })
    .returning("id")
    .executeTakeFirstOrThrow();
  await cutoverReads.db
    .insertInto("productionEvent")
    .values({
      jobOperationId: operation.id,
      type: "Labor",
      startTime: datetime.timestamp(),
      companyId: cutoverReads.companyId,
      createdBy: USER
    })
    .execute();

  const { checks } = await getActivationReadiness(cutoverReads.db, {
    companyId: cutoverReads.companyId,
    cutoverDate: cutoverReads.cutoverDate
  });
  const legacyJobs = checks.find((c) => c.key === "legacy-jobs")!;

  // The Draft and Planned jobs took no cost, and J-DONE is closed.
  expect(legacyJobs).toMatchObject({ passed: false, count: 2 });
  expect(legacyJobs.items.map((item) => item.readableId)).toEqual([
    "J-ISSUED",
    "J-TIMED"
  ]);
});

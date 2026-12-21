// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Invoice-first purchasing across the accounting enable. A purchase invoice
// posted before the cutover for parts not yet received accrues GR/IR on
// `purchase-invoice:<poLineId>`. The enable supersedes that journal, so the
// opening journal must carry the accrual, or a receipt after the cutover
// costs the parts at PO cost and GR/IR keeps the difference.

import {
  getCutoverInventory,
  getMigrationClearing,
  saveOpeningTrialBalance
} from "@carbon/database/accounting-cutover-reads";
import {
  type UnbookedCompany,
  glBalance,
  moveBeforeCutover,
  createUnbookedCompany
} from "@tests/helpers/accounting-activation";
import { USER, unwrap, seedBatch } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { activateAccounting } from "~/modules/accounting/accounting.service";
import { postReceipt } from "~/modules/inventory/inventory.service";
import { postPurchaseInvoice } from "~/modules/invoicing/invoicing.service";
import { invokePosting, invokeCreate } from "~/modules/shared/shared.service";

/** A purchase order for 5 parts at `unitPrice`; returns its line id. */
async function orderFiveParts(company: UnbookedCompany, unitPrice: number) {
  const purchaseOrderId = `${company.prefix}-po`;
  const line = await seedBatch(company, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseOrder")
      .values({
        id: purchaseOrderId,
        purchaseOrderId: "PO-1",
        supplierId: company.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "To Receive and Invoice",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseOrderDelivery")
      .values({
        id: purchaseOrderId,
        locationId: company.locationId,
        companyId: company.companyId
      })
      .execute();
    return trx
      .insertInto("purchaseOrderLine")
      .values({
        purchaseOrderId,
        purchaseOrderLineType: "Part",
        itemId: company.partId,
        purchaseQuantity: 5,
        supplierUnitPrice: unitPrice,
        exchangeRate: 1,
        conversionFactor: 1,
        inventoryUnitOfMeasureCode: "EA",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
  });
  return { purchaseOrderId, purchaseOrderLineId: line.id };
}

/** Invoices the 5 ordered parts at `unitPrice`, none of them received. */
async function invoiceFiveParts(
  company: UnbookedCompany,
  order: { purchaseOrderId: string; purchaseOrderLineId: string },
  unitPrice: number
) {
  const invoiceId = `${company.prefix}-purchase-invoice`;
  await seedBatch(company, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseInvoice")
      .values({
        id: invoiceId,
        invoiceId: "PI-1",
        supplierId: company.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("purchaseInvoiceDelivery")
      .values({ id: invoiceId, companyId: company.companyId })
      .execute();
    await trx
      .insertInto("purchaseInvoiceLine")
      .values({
        invoiceId,
        invoiceLineType: "Part",
        itemId: company.partId,
        purchaseOrderId: order.purchaseOrderId,
        purchaseOrderLineId: order.purchaseOrderLineId,
        quantity: 5,
        supplierUnitPrice: unitPrice,
        exchangeRate: 1,
        conversionFactor: 1,
        inventoryUnitOfMeasureCode: "EA",
        purchaseUnitOfMeasureCode: "EA",
        locationId: company.locationId,
        companyId: company.companyId,
        createdBy: USER
      })
      .execute();
  });
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-purchase-invoice",
      { type: "post", invoiceId },
      postPurchaseInvoice
    )
  );
  return invoiceId;
}

test("a receipt after the enable clears the GR/IR accrual of an invoice posted before it, at the invoice's cost", async ({
  db
}) => {
  const company = await createUnbookedCompany(db);
  // Before the cutover: 5 parts ordered at 8 and invoiced at 9, none
  // received. The invoice accrues 45 on GR/IR.
  const order = await orderFiveParts(company, 8);
  const invoiceId = await invoiceFiveParts(company, order, 9);
  await moveBeforeCutover(company);
  await seedBatch({ db }, async (trx) => {
    await trx
      .updateTable("purchaseInvoice")
      .set({
        postingDate: company.beforeCutover,
        dateIssued: company.beforeCutover
      })
      .where("companyId", "=", company.companyId)
      .where("id", "=", invoiceId)
      .execute();
  });

  // The prior system's trial balance: the payable and the accrual.
  await db
    .updateTable("accountDefault")
    .set({ scrapAccount: company.account("scrap") })
    .where("companyId", "=", company.companyId)
    .execute();
  const args = {
    companyId: company.companyId,
    cutoverDate: company.cutoverDate
  };
  expect(await getCutoverInventory(db, args)).toEqual([]);
  await saveOpeningTrialBalance(db, {
    ...args,
    userId: USER,
    lines: [
      { accountId: company.account("grni"), debit: 45, credit: 0 },
      { accountId: company.account("payables"), debit: 0, credit: 45 }
    ]
  });

  // Carbon opens the accrual on GR/IR, so GR/IR ties at 45.
  const reference = `purchase-invoice:${order.purchaseOrderLineId}`;
  const clearing = await getMigrationClearing(db, args);
  expect(
    clearing.items.filter(
      (item) => item.openItemType === "Invoiced Not Received"
    )
  ).toEqual([
    expect.objectContaining({
      accountId: company.account("grni"),
      amount: -45,
      documentLineReference: reference,
      description: "GR/IR Clearing",
      quantity: 5,
      accrual: true
    })
  ]);
  expect(
    clearing.rows.find((row) => row.accountId === company.account("grni"))
  ).toMatchObject({ trialBalance: 45, carbon: 45, difference: 0 });
  expect(clearing.total).toBe(0);

  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "activate-accounting",
      {
        ...args,
        confirmation: company.companyName
      },
      activateAccounting
    )
  );

  // The opening journal's accrual line, keyed as the invoice wrote it.
  const accrualLines = await db
    .selectFrom("journalLine as line")
    .innerJoin("journal", (join) =>
      join
        .onRef("journal.id", "=", "line.journalId")
        .onRef("journal.companyId", "=", "line.companyId")
    )
    .select(["line.amount", "line.quantity", "journal.sourceType"])
    .where("line.companyId", "=", company.companyId)
    .where("line.accountId", "=", company.account("grni"))
    .where("line.documentLineReference", "=", reference)
    .where("line.accrual", "=", true)
    .where("journal.status", "=", "Posted")
    .execute();
  expect(accrualLines).toEqual([
    { amount: -45, quantity: 5, sourceType: "Opening Balance" }
  ]);
  expect(await glBalance(company, "grni")).toBeCloseTo(-45, 6);
  expect(await glBalance(company, "migration-clearing")).toBeCloseTo(0, 6);

  // After the cutover: the 5 parts arrive. The receipt costs them at
  // the accrual (9), not the PO price (8), and clears the accrual.
  const receipt = unwrap(
    await invokeCreate(handlesOf(company.ctx), {
      type: "receiptFromPurchaseOrder",
      purchaseOrderId: order.purchaseOrderId,
      locationId: company.locationId
    })
  );
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-receipt",
      { type: "post", receiptId: receipt.id },
      postReceipt
    )
  );

  const layer = await db
    .selectFrom("costLedger")
    .select(["quantity", "cost"])
    .where("companyId", "=", company.companyId)
    .where("documentId", "=", receipt.id)
    .executeTakeFirstOrThrow();
  expect(Number(layer.quantity)).toBe(5);
  expect(Number(layer.cost)).toBeCloseTo(45, 6);
  expect(await glBalance(company, "grni")).toBeCloseTo(0, 6);
  expect(await glBalance(company, "inventory")).toBeCloseTo(45, 6);
  expect(await glBalance(company, "payables")).toBeCloseTo(45, 6);
});

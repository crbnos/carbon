// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A purchase invoice for a stocked part. With no order behind it the invoice
// is the receipt: it brings the stock, the cost layer and the journal. Behind
// a receipt it only turns goods received not invoiced into a payable.
//
// Every purchase here is 2 boxes of 5 brackets at 55 EUR a box, with 5.50 of
// line freight, 2.20 of tax and 11 of header freight: 128.70 EUR, which at
// 1.1 EUR a dollar is 117 for 10 brackets.

import {
  type Company,
  stampCutover,
  unwrap,
  USER,
  seedBatch
} from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { postReceipt } from "~/modules/inventory/inventory.service";
import {
  createPurchaseInvoiceFromPurchaseOrder,
  getApTieOut,
  postPurchaseInvoice,
  voidPurchaseInvoice
} from "~/modules/invoicing/invoicing.server";
import { invokeCreate, invokePosting } from "~/modules/shared/shared.service";

const BOXES = {
  supplierUnitPrice: 55,
  supplierShippingCost: 5.5,
  supplierTaxAmount: 2.2,
  exchangeRate: 1.1,
  conversionFactor: 5,
  inventoryUnitOfMeasureCode: "EA"
};

/** Open books, euros, and what a purchase document needs to number itself. */
async function openBooks(company: Company) {
  const { companyId, supplierId } = company;
  await stampCutover(company);
  return seedBatch(company, async (trx) => {
    await trx
      .insertInto("currency")
      .values({
        code: "EUR",
        decimalPlaces: 2,
        companyGroupId: company.groupId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("sequence")
      .values({
        table: "purchaseInvoice",
        name: "Purchase invoice",
        prefix: "AP-",
        companyId
      })
      .execute();
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId, companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    return {
      supplierId,
      supplierInteractionId: interaction.id,
      currencyCode: "EUR",
      exchangeRate: 1.1,
      companyId,
      createdBy: USER
    };
  });
}

/** A Draft invoice with no order behind it. */
async function draftDirectInvoice(company: Company) {
  const { prefix, companyId, locationId, partId, today } = company;
  const invoiceId = `${prefix}-invoice`;
  const header = await openBooks(company);
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("purchaseInvoice")
      .values({
        ...header,
        id: invoiceId,
        invoiceId: "AP-1",
        status: "Draft",
        dateIssued: today,
        locationId
      })
      .execute();
    await trx
      .insertInto("purchaseInvoiceDelivery")
      .values({
        id: invoiceId,
        locationId,
        supplierShippingCost: 11,
        companyId
      })
      .execute();
    await trx
      .insertInto("purchaseInvoiceLine")
      .values({
        ...BOXES,
        invoiceId,
        invoiceLineType: "Part",
        itemId: partId,
        quantity: 2,
        locationId,
        companyId,
        createdBy: USER
      })
      .execute();
  });
  return invoiceId;
}

/** A purchase order, received whole. */
async function receivedOrder(company: Company) {
  const { prefix, ctx, companyId, locationId, partId } = company;
  const purchaseOrderId = `${prefix}-order`;
  const header = await openBooks(company);
  await seedBatch(company, async (trx) => {
    await trx
      .insertInto("purchaseOrder")
      .values({
        ...header,
        id: purchaseOrderId,
        purchaseOrderId: "PO-1",
        status: "To Receive and Invoice"
      })
      .execute();
    await trx
      .insertInto("purchaseOrderDelivery")
      .values({
        id: purchaseOrderId,
        locationId,
        supplierShippingCost: 11,
        companyId
      })
      .execute();
    await trx
      .insertInto("purchaseOrderPayment")
      .values({
        id: purchaseOrderId,
        invoiceSupplierId: company.supplierId,
        companyId
      })
      .execute();
    await trx
      .insertInto("purchaseOrderLine")
      .values({
        ...BOXES,
        purchaseOrderId,
        purchaseOrderLineType: "Part",
        itemId: partId,
        purchaseQuantity: 2,
        purchaseUnitOfMeasureCode: "EA",
        locationId,
        companyId,
        createdBy: USER
      })
      .execute();
  });
  const receipt = unwrap(
    await invokeCreate(handlesOf(ctx), {
      type: "receiptFromPurchaseOrder",
      purchaseOrderId,
      locationId
    })
  );
  unwrap(
    await invokePosting(
      handlesOf(ctx),
      "post-receipt",
      { type: "post", receiptId: receipt.id },
      postReceipt
    )
  );
  return purchaseOrderId;
}

/** The part's stock rows. */
async function stockOf({ db, companyId, partId }: Company) {
  const rows = await db
    .selectFrom("itemLedger")
    .select(["entryType", "documentType", "documentId", "quantity"])
    .where("companyId", "=", companyId)
    .where("itemId", "=", partId)
    .orderBy("entryNumber")
    .execute();
  return rows.map((row) => ({ ...row, quantity: Number(row.quantity) }));
}

/** The part's cost rows. */
async function layersOf({ db, companyId, partId }: Company) {
  const rows = await db
    .selectFrom("costLedger")
    .select(["documentId", "quantity", "cost", "remainingQuantity"])
    .where("companyId", "=", companyId)
    .where("itemId", "=", partId)
    .orderBy("entryNumber")
    .execute();
  return rows.map((row) => ({
    documentId: row.documentId,
    quantity: Number(row.quantity),
    cost: Number(row.cost),
    remainingQuantity: Number(row.remainingQuantity)
  }));
}

/** What the general ledger holds on each account that moved, in its natural
 *  balance, and the payables its subledger disagrees with. */
async function booksOf(
  company: Company,
  ctx: Parameters<typeof getApTieOut>[0]
) {
  const { db, companyId, prefix, today } = company;
  const rows = await db
    .selectFrom("journalLine")
    .innerJoin("journal", "journal.id", "journalLine.journalId")
    .select(["journalLine.accountId", "journalLine.amount"])
    .where("journalLine.companyId", "=", companyId)
    .where("journal.status", "in", ["Posted", "Reversed"])
    .execute();
  const balances: Record<string, number> = {};
  for (const row of rows) {
    const account = row.accountId!.slice(prefix.length + 1);
    balances[account] = (balances[account] ?? 0) + Number(row.amount);
  }
  const tieOut = unwrap(await getApTieOut(ctx, { asOfDate: today }));
  return { balances, payablesVariance: Number(tieOut.variance) };
}

test("a direct invoice receives its part, and its void takes everything back", async ({
  company,
  as
}) => {
  const ctx = as.system();
  const invoiceId = await draftDirectInvoice(company);

  unwrap(await postPurchaseInvoice(ctx, { invoiceId }));

  const received = {
    entryType: "Positive Adjmt.",
    documentType: "Purchase Receipt",
    documentId: invoiceId,
    quantity: 10
  };
  expect(await stockOf(company)).toEqual([received]);
  expect(await layersOf(company)).toEqual([
    { documentId: invoiceId, quantity: 10, cost: 117, remainingQuantity: 10 }
  ]);
  expect(await booksOf(company, ctx)).toEqual({
    balances: { inventory: 117, payables: 117 },
    payablesVariance: 0
  });

  unwrap(await voidPurchaseInvoice(ctx, { invoiceId }));

  expect(await stockOf(company)).toEqual([
    received,
    { ...received, entryType: "Negative Adjmt.", quantity: -10 }
  ]);
  expect(
    (await layersOf(company)).map((layer) => [layer.quantity, layer.cost])
  ).toEqual([
    [10, 117],
    [-10, -117]
  ]);
  expect(await booksOf(company, ctx)).toEqual({
    balances: { inventory: 0, payables: 0 },
    payablesVariance: 0
  });
});

test("voiding a direct invoice closes its cost layer, so no later issue draws it", async ({
  company,
  as
}) => {
  const ctx = as.system();
  const invoiceId = await draftDirectInvoice(company);
  unwrap(await postPurchaseInvoice(ctx, { invoiceId }));

  unwrap(await voidPurchaseInvoice(ctx, { invoiceId }));

  expect(
    (await layersOf(company)).map((layer) => layer.remainingQuantity)
  ).toEqual([0, 0]);
});

test("an invoice that matches its receipt adds no variance, stock or cost, and its void leaves the receipt's", async ({
  company,
  as
}) => {
  const ctx = as.system();
  const purchaseOrderId = await receivedOrder(company);
  const stock = await stockOf(company);
  const layers = await layersOf(company);
  const orderOf = async () => {
    const order = await company.db
      .selectFrom("purchaseOrder as po")
      .innerJoin("purchaseOrderLine as line", "line.purchaseOrderId", "po.id")
      .select(["po.status", "line.quantityInvoiced", "line.invoicedComplete"])
      .where("po.id", "=", purchaseOrderId)
      .executeTakeFirstOrThrow();
    return { ...order, quantityInvoiced: Number(order.quantityInvoiced) };
  };
  expect(stock.map((row) => row.quantity)).toEqual([10]);
  expect(layers.map((row) => [row.cost, row.remainingQuantity])).toEqual([
    [117, 10]
  ]);
  expect((await booksOf(company, ctx)).balances).toEqual({
    inventory: 117,
    grni: 117
  });

  const invoice = unwrap(
    await createPurchaseInvoiceFromPurchaseOrder(ctx, { purchaseOrderId })
  );
  unwrap(await postPurchaseInvoice(ctx, { invoiceId: invoice.id! }));

  expect(await booksOf(company, ctx)).toEqual({
    balances: { inventory: 117, grni: 0, payables: 117 },
    payablesVariance: 0
  });
  expect(await stockOf(company)).toEqual(stock);
  expect(await layersOf(company)).toEqual(layers);
  // In boxes, as ordered.
  expect(await orderOf()).toEqual({
    status: "Completed",
    quantityInvoiced: 2,
    invoicedComplete: true
  });

  unwrap(await voidPurchaseInvoice(ctx, { invoiceId: invoice.id! }));

  expect(await booksOf(company, ctx)).toEqual({
    balances: { inventory: 117, grni: 117, payables: 0 },
    payablesVariance: 0
  });
  expect(await stockOf(company)).toEqual(stock);
  expect(await layersOf(company)).toEqual(layers);
  expect(await orderOf()).toEqual({
    status: "To Invoice",
    quantityInvoiced: 0,
    invoicedComplete: false
  });
});

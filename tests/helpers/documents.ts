// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Documents a company receives, ships, invoices and pays, posted through the
// app's own postings.

import { sql } from "kysely";
import {
  postInventoryAdjustment,
  postReceipt,
  postShipment
} from "~/modules/inventory/inventory.service";
import {
  postMemo,
  postPayment,
  postPurchaseInvoice,
  postSalesInvoice
} from "~/modules/invoicing/invoicing.service";
import { invokePosting, invokeCreate } from "~/modules/shared/shared.service";
import { type Company, seedBatch, USER, unwrap } from "./company";
import { handlesOf } from "./handles";

/** Puts `quantity` parts on hand at `locationId`, in `storageUnitId` when given, with a positive adjustment. */
export async function stockPart(
  f: Company,
  quantity: number,
  locationId: string = f.locationId,
  storageUnitId?: string
) {
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-inventory-adjustment",
      {
        adjustmentType: "Positive Adjmt.",
        itemId: f.partId,
        locationId,
        storageUnitId,
        quantity
      },
      postInventoryAdjustment
    )
  );
}

export async function receiveFromPurchaseOrder(
  f: Company,
  key = "1",
  unitPrice = 10
): Promise<string> {
  const receiptId = await draftReceiptFromPurchaseOrder(f, key, unitPrice);
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-receipt",
      { type: "post", receiptId },
      postReceipt
    )
  );
  return receiptId;
}

/** A Draft receipt for 10 of the part, on a new purchase order. */
export async function draftReceiptFromPurchaseOrder(
  f: Company,
  key = "1",
  unitPrice = 10
): Promise<string> {
  const purchaseOrderId = `${f.prefix}-po-${key}`;
  await seedBatch(f, async (trx) => {
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: f.supplierId, companyId: f.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("purchaseOrder")
      .values({
        id: purchaseOrderId,
        purchaseOrderId: `PO-${key}`,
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
    await trx
      .insertInto("purchaseOrderLine")
      .values({
        purchaseOrderId,
        purchaseOrderLineType: "Part",
        itemId: f.partId,
        purchaseQuantity: 10,
        supplierUnitPrice: unitPrice,
        exchangeRate: 1,
        conversionFactor: 1,
        inventoryUnitOfMeasureCode: "EA",
        locationId: f.locationId,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  const receipt = unwrap(
    await invokeCreate(handlesOf(f.ctx), {
      type: "receiptFromPurchaseOrder",
      purchaseOrderId,
      locationId: f.locationId
    })
  );
  return receipt.id;
}

/** Another Draft receipt of the same order lines: a copy of `receiptId`'s
 *  rows, its ids suffixed with `key`. Making a purchase order receipt is slow;
 *  a test that needs many copies one. */
export async function copyDraftReceipt(
  f: Company,
  receiptId: string,
  key: string
): Promise<string> {
  const id = `${receiptId}-${key}`;
  await sql`
    INSERT INTO "receipt"
    SELECT (jsonb_populate_record(r, jsonb_build_object('id', ${id}::text, 'receiptId', r."receiptId" || ${`-${key}`}::text))).*
    FROM "receipt" r WHERE r.id = ${receiptId}
  `.execute(f.db);
  await sql`
    INSERT INTO "receiptLine"
    SELECT (jsonb_populate_record(l, jsonb_build_object('id', l.id || ${`-${key}`}::text, 'receiptId', ${id}::text))).*
    FROM "receiptLine" l WHERE l."receiptId" = ${receiptId}
  `.execute(f.db);
  return id;
}

export async function shipSalesOrder(f: Company, key = "1"): Promise<string> {
  const shipmentId = await draftSalesOrderShipment(f, key);
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-shipment",
      { type: "post", shipmentId },
      postShipment
    )
  );
  return shipmentId;
}

/** A Draft shipment of all 4 parts of a new sales order, not yet posted;
 *  with `assetId`, the order also sells that fixed asset. */
export async function draftSalesOrderShipment(
  f: Company,
  key = "1",
  assetId?: string
): Promise<string> {
  const salesOrderId = `${f.prefix}-so-${key}`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("salesOrder")
      .values({
        id: salesOrderId,
        salesOrderId: `SO-${key}`,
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
    if (assetId) {
      await trx
        .insertInto("salesOrderLine")
        .values({
          salesOrderId,
          salesOrderLineType: "Fixed Asset",
          assetId,
          saleQuantity: 1,
          unitPrice: 300,
          locationId: f.locationId,
          companyId: f.companyId,
          createdBy: USER
        })
        .execute();
    }
  });
  const shipment = unwrap(
    await invokeCreate(handlesOf(f.ctx), {
      type: "shipmentFromSalesOrder",
      salesOrderId,
      locationId: f.locationId
    })
  );
  return shipment.id;
}

/** The dates a migrated document was issued and is due. */
type DocumentDates = { dateIssued?: string; dateDue?: string };

/** A Draft sales invoice for one service line of 100. */
export async function draftServiceInvoice(
  f: Pick<Company, "db" | "prefix" | "companyId" | "customerId" | "serviceId">,
  dates: DocumentDates = {},
  key = ""
): Promise<string> {
  const invoiceId = `${f.prefix}-sales-invoice${key}`;
  await seedBatch(f, async (trx) => {
    await trx
      .insertInto("salesInvoice")
      .values({
        id: invoiceId,
        invoiceId: `INV-1${key}`,
        customerId: f.customerId,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        ...dates,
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
  return invoiceId;
}

/** `key` tells apart the invoices of one company. */
export async function postServiceInvoice(
  f: Company,
  key = ""
): Promise<string> {
  const invoiceId = await draftServiceInvoice(f, {}, key);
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

/** A Draft purchase invoice for one G/L Account line of 60. */
export async function draftSuppliesInvoice(
  f: Pick<Company, "db" | "prefix" | "companyId" | "supplierId"> & {
    account: (name: "supplies") => string;
  },
  dates: DocumentDates = {},
  key = ""
): Promise<string> {
  const invoiceId = `${f.prefix}-purchase-invoice${key}`;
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
        invoiceId: `PI-1${key}`,
        supplierId: f.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        exchangeRate: 1,
        status: "Draft",
        ...dates,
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
        invoiceLineType: "G/L Account",
        accountId: f.account("supplies"),
        quantity: 1,
        supplierUnitPrice: 60,
        exchangeRate: 1,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
  });
  return invoiceId;
}

/** `key` tells apart the invoices of one company. */
export async function postSuppliesInvoice(
  f: Company,
  key = ""
): Promise<string> {
  const invoiceId = await draftSuppliesInvoice(f, {}, key);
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

/** A supplier payment a person entered against one invoice, posted. Returns its id. */
export async function paySupplierInvoice(
  f: Company,
  args: { supplierId: string; invoiceId: string; amount: number }
): Promise<string> {
  const { supplierId, invoiceId, amount } = args;
  const paymentId = await seedBatch(f, async (trx) => {
    const payment = await trx
      .insertInto("payment")
      .values({
        paymentId: `PAY-${f.prefix}-hand`,
        paymentType: "Disbursement",
        status: "Draft",
        supplierId,
        paymentDate: f.today,
        postingDate: f.today,
        currencyCode: "USD",
        exchangeRate: 1,
        totalAmount: amount,
        bankAccount: f.account("bank"),
        companyId: f.companyId,
        createdBy: USER
      })
      .returning("id")
      .executeTakeFirstOrThrow();
    await trx
      .insertInto("invoiceSettlement")
      .values({
        paymentId: payment.id,
        targetPurchaseInvoiceId: invoiceId,
        sourceAmount: amount,
        appliedAmount: amount,
        sourceExchangeRate: 1,
        targetExchangeRate: 1,
        appliedDate: f.today,
        companyId: f.companyId,
        createdBy: USER
      })
      .execute();
    return payment.id;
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

export async function payInvoice(
  f: Company,
  invoiceId: string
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
        totalAmount: 100,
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
        sourceAmount: 100,
        appliedAmount: 100,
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

/** A Draft customer credit memo of 20. */
export async function draftCreditMemo(
  f: Pick<Company, "db" | "prefix" | "companyId" | "customerId" | "today">,
  memoDate: string = f.today
): Promise<string> {
  const memoId = `${f.prefix}-memo`;
  await f.db
    .insertInto("memo")
    .values({
      id: memoId,
      memoId: "CM-1",
      customerId: f.customerId,
      direction: "Credit",
      memoDate,
      currencyCode: "USD",
      exchangeRate: 1,
      amount: 20,
      companyId: f.companyId,
      createdBy: USER
    })
    .execute();
  return memoId;
}

export async function postCreditMemo(f: Company): Promise<string> {
  const memoId = await draftCreditMemo(f);
  unwrap(
    await invokePosting(
      handlesOf(f.ctx),
      "post-memo",
      { type: "post", memoId },
      postMemo
    )
  );
  return memoId;
}

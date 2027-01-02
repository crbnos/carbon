// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A sales invoice made from an order or from one of its shipments bills what
// no invoice bills yet, at the order's terms and the tax in force on its date.

import { parseDate } from "@internationalized/date";
import { type Company, seed, unwrap, USER } from "@tests/helpers/company";
import { handlesOf } from "@tests/helpers/handles";
import { expect, test } from "@tests/helpers/test";
import { postShipment } from "~/modules/inventory/inventory.service";
import {
  createSalesInvoiceFromSalesOrder,
  createSalesInvoiceFromShipment
} from "~/modules/invoicing/invoicing.server";
import { postSalesInvoice } from "~/modules/invoicing/invoicing.service";
import { invokeCreate, invokePosting } from "~/modules/shared/shared.service";

/** A euro order for 10 brackets at 25 with an add-on of 100 and a freight of
 *  30, a line already invoiced and a line a contract bills. Its brackets carry
 *  a tax code that was 5% when the order was taken and is 10% from today. */
async function createOrder(company: Company) {
  const { prefix, companyId, locationId, customerId, today } = company;
  const salesOrderId = `${prefix}-order`;
  const lineId = `${prefix}-line`;
  const taxCodeId = `${prefix}-vat`;
  const paymentTermId = `${prefix}-term`;
  const line = {
    salesOrderId,
    salesOrderLineType: "Part" as const,
    itemId: company.partId,
    methodType: "Pull from Inventory" as const,
    unitOfMeasureCode: "EA",
    locationId,
    exchangeRate: 0.8,
    companyId,
    createdBy: USER
  };
  await seed(company, async (trx) => {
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
        table: "salesInvoice",
        name: "Sales invoice",
        prefix: "AR-",
        companyId
      })
      .execute();
    await trx
      .insertInto("paymentTerm")
      .values({
        id: paymentTermId,
        name: "Net 30",
        daysDue: 30,
        daysDiscount: 0,
        discountPercentage: 0,
        calculationMethod: "Net",
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("taxCode")
      .values({ id: taxCodeId, name: "VAT", companyId, createdBy: USER })
      .execute();
    await trx
      .insertInto("taxCodeComponent")
      .values(
        [
          {
            taxPercent: 0.05,
            effectiveDate: null,
            expirationDate: parseDate(today).subtract({ days: 1 }).toString()
          },
          { taxPercent: 0.1, effectiveDate: today, expirationDate: null }
        ].map((component) => ({
          ...component,
          name: "VAT",
          taxCodeId,
          companyId,
          createdBy: USER
        }))
      )
      .execute();
    await trx
      .insertInto("salesOrder")
      .values({
        id: salesOrderId,
        salesOrderId: "SO-1",
        status: "To Ship and Invoice",
        customerId,
        customerReference: "PO-77",
        currencyCode: "EUR",
        exchangeRate: 0.8,
        locationId,
        companyId,
        createdBy: USER
      })
      .execute();
    await trx
      .insertInto("salesOrderShipment")
      .values({ id: salesOrderId, shippingCost: 30, locationId, companyId })
      .execute();
    await trx
      .insertInto("salesOrderPayment")
      .values({
        id: salesOrderId,
        invoiceCustomerId: customerId,
        paymentTermId,
        companyId
      })
      .execute();
    await trx
      .insertInto("salesOrderLine")
      .values([
        {
          ...line,
          id: lineId,
          saleQuantity: 10,
          unitPrice: 25,
          addOnCost: 100,
          taxCodeId,
          taxPercent: 0.05
        },
        {
          ...line,
          id: `${prefix}-line-invoiced`,
          saleQuantity: 3,
          quantityInvoiced: 3,
          unitPrice: 7
        },
        {
          ...line,
          id: `${prefix}-line-contract`,
          saleQuantity: 1,
          invoicedComplete: true,
          unitPrice: 500
        }
      ])
      .execute();
  });
  return { salesOrderId, lineId, taxCodeId, paymentTermId };
}

/** Posts a shipment of `quantity` of one order line; the other lines ship
 *  none. */
async function ship(
  company: Company,
  salesOrderId: string,
  lineId: string,
  quantity: number
) {
  const { db, ctx, companyId, locationId } = company;
  const shipment = unwrap(
    await invokeCreate(handlesOf(ctx), {
      type: "shipmentFromSalesOrder",
      salesOrderId,
      locationId
    })
  );
  await db
    .updateTable("shipmentLine")
    .set({ shippedQuantity: 0 })
    .where("shipmentId", "=", shipment.id)
    .where("companyId", "=", companyId)
    .execute();
  await db
    .updateTable("shipmentLine")
    .set({ shippedQuantity: quantity })
    .where("shipmentId", "=", shipment.id)
    .where("lineId", "=", lineId)
    .where("companyId", "=", companyId)
    .execute();
  unwrap(
    await invokePosting(
      handlesOf(ctx),
      "post-shipment",
      { type: "post", shipmentId: shipment.id },
      postShipment
    )
  );
  return shipment.id;
}

async function postInvoice(company: Company, invoiceId: string) {
  unwrap(
    await invokePosting(
      handlesOf(company.ctx),
      "post-sales-invoice",
      { type: "post", invoiceId },
      postSalesInvoice
    )
  );
}

async function invoiceOf(company: Company, id: string) {
  const { db, companyId } = company;
  const header = await db
    .selectFrom("salesInvoice as invoice")
    .innerJoin("salesInvoiceShipment as shipping", "shipping.id", "invoice.id")
    .select([
      "invoice.status",
      "invoice.customerId",
      "invoice.customerReference",
      "invoice.invoiceCustomerId",
      "invoice.paymentTermId",
      "invoice.currencyCode",
      "invoice.exchangeRate",
      "invoice.dateIssued",
      "invoice.shipmentId",
      "shipping.shippingCost"
    ])
    .where("invoice.id", "=", id)
    .where("invoice.companyId", "=", companyId)
    .executeTakeFirstOrThrow();
  const lines = await db
    .selectFrom("salesInvoiceLine")
    .select([
      "salesOrderId",
      "salesOrderLineId",
      "quantity",
      "unitPrice",
      "addOnCost",
      "taxCodeId",
      "taxPercent",
      "exchangeRate"
    ])
    .where("invoiceId", "=", id)
    .where("companyId", "=", companyId)
    .execute();
  return {
    ...header,
    exchangeRate: Number(header.exchangeRate),
    shippingCost: Number(header.shippingCost),
    lines: lines.map((line) => ({
      ...line,
      quantity: Number(line.quantity),
      unitPrice: Number(line.unitPrice),
      addOnCost: Number(line.addOnCost),
      taxPercent: Number(line.taxPercent),
      exchangeRate: Number(line.exchangeRate)
    }))
  };
}

test("a shipment's invoice bills what it shipped, and the order's then bills the rest", async ({
  company,
  as
}) => {
  const order = await createOrder(company);
  const shipmentId = await ship(company, order.salesOrderId, order.lineId, 4);
  const header = {
    status: "Draft",
    customerId: company.customerId,
    customerReference: "PO-77",
    invoiceCustomerId: company.customerId,
    paymentTermId: order.paymentTermId,
    currencyCode: "EUR",
    exchangeRate: 0.8,
    dateIssued: company.today
  };
  const line = {
    salesOrderId: order.salesOrderId,
    salesOrderLineId: order.lineId,
    unitPrice: 25,
    taxCodeId: order.taxCodeId,
    // The code's rate on the invoice's date, not the 5% the order kept.
    taxPercent: 0.1,
    exchangeRate: 0.8
  };

  const first = unwrap(
    await createSalesInvoiceFromShipment(as.system(), { shipmentId })
  );
  expect(await invoiceOf(company, first.id!)).toEqual({
    ...header,
    shipmentId,
    shippingCost: 30,
    // 4 of 10: 40 of the add-on's 100.
    lines: [{ ...line, quantity: 4, addOnCost: 40 }]
  });

  await postInvoice(company, first.id!);
  const rest = unwrap(
    await createSalesInvoiceFromSalesOrder(as.system(), {
      salesOrderId: order.salesOrderId
    })
  );
  expect(await invoiceOf(company, rest.id!)).toEqual({
    ...header,
    shipmentId: null,
    // The first invoice billed the order's freight.
    shippingCost: 0,
    lines: [{ ...line, quantity: 6, addOnCost: 60 }]
  });

  await postInvoice(company, rest.id!);
  const none = await createSalesInvoiceFromSalesOrder(as.system(), {
    salesOrderId: order.salesOrderId
  });
  expect(none).toBeRefused({ category: "validation" });
});

test("after two shipments' invoices bill 8 of a line's 10, the order's invoice bills the other 2", async ({
  company,
  as
}) => {
  const order = await createOrder(company);
  for (const _ of [1, 2]) {
    const shipmentId = await ship(company, order.salesOrderId, order.lineId, 4);
    const invoice = unwrap(
      await createSalesInvoiceFromShipment(as.system(), { shipmentId })
    );
    await postInvoice(company, invoice.id!);
  }

  const rest = unwrap(
    await createSalesInvoiceFromSalesOrder(as.system(), {
      salesOrderId: order.salesOrderId
    })
  );

  expect(await invoiceOf(company, rest.id!)).toMatchObject({
    lines: [{ salesOrderLineId: order.lineId, quantity: 2 }]
  });
});

test("a shipment of only a line a contract bills makes no invoice", async ({
  company,
  as
}) => {
  const order = await createOrder(company);
  const shipmentId = await ship(
    company,
    order.salesOrderId,
    `${company.prefix}-line-contract`,
    1
  );

  const result = await createSalesInvoiceFromShipment(as.system(), {
    shipmentId
  });

  expect(result).toBeRefused({ category: "validation" });
  expect(
    await company.db
      .selectFrom("salesInvoice")
      .select("id")
      .where("companyId", "=", company.companyId)
      .execute()
  ).toEqual([]);
});

test("an order no invoice bills yet is billed whole, its freight included", async ({
  company,
  as
}) => {
  const order = await createOrder(company);

  const { id } = unwrap(
    await createSalesInvoiceFromSalesOrder(as.system(), {
      salesOrderId: order.salesOrderId
    })
  );

  expect(await invoiceOf(company, id!)).toMatchObject({
    shippingCost: 30,
    lines: [{ salesOrderLineId: order.lineId, quantity: 10, addOnCost: 100 }]
  });
});

test("another company's order or shipment is not invoiced", async ({
  company,
  otherCompany,
  as
}) => {
  const order = await createOrder(otherCompany);
  const shipmentId = await ship(
    otherCompany,
    order.salesOrderId,
    order.lineId,
    4
  );

  const results = [
    await createSalesInvoiceFromSalesOrder(as.system(), {
      salesOrderId: order.salesOrderId
    }),
    await createSalesInvoiceFromShipment(as.system(), { shipmentId })
  ];

  expect(
    results.map((result) =>
      result.isErr() ? result.error.category : undefined
    )
  ).toEqual(["notFound", "notFound"]);
  expect(
    await company.db
      .selectFrom("salesInvoice")
      .select("id")
      .where("companyId", "in", [company.companyId, otherCompany.companyId])
      .execute()
  ).toEqual([]);
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// What a purchase order or purchase invoice stores of the money it is sent,
// against the live database: supplier tax and shipping at the document
// currency's decimals (USD here, 2), and a unit price of at most five.

import { type Company, seed, USER } from "@e2e/helpers/company";
import { expect, test } from "@e2e/helpers/test";
import * as invoicing from "~/modules/invoicing/invoicing.server";
import * as purchasing from "~/modules/purchasing/purchasing.server";

const PURCHASING = { purchasing: "all" } as const;
const INVOICING = { invoicing: "all" } as const;

/** A Draft USD order and a Draft USD invoice of the company's supplier. */
async function documents(company: Company) {
  const purchaseOrderId = `${company.prefix}-po`;
  const invoiceId = `${company.prefix}-pi`;
  await seed(company, async (trx) => {
    const { id: supplierInteractionId } = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: company.supplierId, companyId: company.companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    const header = {
      supplierId: company.supplierId,
      supplierInteractionId,
      currencyCode: "USD",
      exchangeRate: 1,
      companyId: company.companyId,
      createdBy: USER
    };
    await trx
      .insertInto("purchaseOrder")
      .values({ ...header, id: purchaseOrderId, purchaseOrderId: "PO-1" })
      .execute();
    await trx
      .insertInto("purchaseOrderDelivery")
      .values({ id: purchaseOrderId, companyId: company.companyId })
      .onConflict((oc) => oc.doNothing())
      .execute();
    await trx
      .insertInto("purchaseInvoice")
      .values({ ...header, id: invoiceId, invoiceId: "PI-1" })
      .execute();
    await trx
      .insertInto("purchaseInvoiceDelivery")
      .values({ id: invoiceId, companyId: company.companyId })
      .onConflict((oc) => oc.doNothing())
      .execute();
  });
  return { purchaseOrderId, invoiceId };
}

const orderLine = (company: Company, purchaseOrderId: string) => ({
  purchaseOrderId,
  purchaseOrderLineType: "Part" as const,
  itemId: company.partId,
  purchaseQuantity: 3000,
  supplierUnitPrice: 0.22323,
  locationId: company.locationId,
  // No code: the amounts sent are the ones stored.
  taxCodeId: ""
});

const invoiceLine = (company: Company, invoiceId: string) => ({
  invoiceId,
  invoiceLineType: "Part" as const,
  itemId: company.partId,
  quantity: 3000,
  supplierUnitPrice: 0.22323,
  locationId: company.locationId,
  taxCodeId: ""
});

const storedOrderLines = (company: Company) =>
  company.db
    .selectFrom("purchaseOrderLine")
    .select([
      "id",
      "supplierUnitPrice",
      "supplierTaxAmount",
      "supplierShippingCost"
    ])
    .where("companyId", "=", company.companyId)
    .execute();

const storedInvoiceLines = (company: Company) =>
  company.db
    .selectFrom("purchaseInvoiceLine")
    .select([
      "id",
      "supplierUnitPrice",
      "supplierTaxAmount",
      "supplierShippingCost"
    ])
    .where("companyId", "=", company.companyId)
    .execute();

test("a purchase order line stores tax and shipping in cents, on create and on update", async ({
  as,
  company
}) => {
  const { purchaseOrderId } = await documents(company);
  const ctx = as.employee(PURCHASING);

  const created = await purchasing.createPurchaseOrderLine(ctx, {
    ...orderLine(company, purchaseOrderId),
    supplierTaxAmount: 302.8864,
    // A tie goes away from zero.
    supplierShippingCost: 12.345
  });
  expect(created.error).toBeNull();
  const [line] = await storedOrderLines(company);
  expect(line).toMatchObject({
    supplierTaxAmount: 302.89,
    supplierShippingCost: 12.35
  });

  const updated = await purchasing.updatePurchaseOrderLine(ctx, {
    ...orderLine(company, purchaseOrderId),
    id: line!.id,
    supplierTaxAmount: 285.5779,
    supplierShippingCost: 12.344
  });
  expect(updated.error).toBeNull();
  expect(await storedOrderLines(company)).toMatchObject([
    { supplierTaxAmount: 285.58, supplierShippingCost: 12.34 }
  ]);
});

test("a purchase invoice line stores tax and shipping in cents, on create and on update", async ({
  as,
  company
}) => {
  const { invoiceId } = await documents(company);
  const ctx = as.employee(INVOICING);

  const created = await invoicing.createPurchaseInvoiceLine(ctx, {
    ...invoiceLine(company, invoiceId),
    supplierTaxAmount: 302.8864,
    supplierShippingCost: 12.345
  });
  expect(created.error).toBeNull();
  const [line] = await storedInvoiceLines(company);
  expect(line).toMatchObject({
    supplierTaxAmount: 302.89,
    supplierShippingCost: 12.35
  });

  const updated = await invoicing.updatePurchaseInvoiceLine(ctx, {
    ...invoiceLine(company, invoiceId),
    id: line!.id,
    supplierTaxAmount: 285.5779,
    supplierShippingCost: 12.344
  });
  expect(updated.error).toBeNull();
  expect(await storedInvoiceLines(company)).toMatchObject([
    { supplierTaxAmount: 285.58, supplierShippingCost: 12.34 }
  ]);
});

test("an order's and an invoice's header shipping is stored in cents", async ({
  as,
  company
}) => {
  const { purchaseOrderId, invoiceId } = await documents(company);

  const order = await purchasing.upsertPurchaseOrderDelivery(
    as.employee(PURCHASING),
    { id: purchaseOrderId, trackingNumber: "", supplierShippingCost: 48.1299 }
  );
  const invoice = await invoicing.upsertPurchaseInvoiceDelivery(
    as.employee(INVOICING),
    { id: invoiceId, supplierShippingCost: 48.1299 }
  );

  expect([order.error, invoice.error]).toEqual([null, null]);
  const shipping = (
    table: "purchaseOrderDelivery" | "purchaseInvoiceDelivery"
  ) =>
    company.db
      .selectFrom(table)
      .select("supplierShippingCost")
      .where("companyId", "=", company.companyId)
      .execute();
  expect(await shipping("purchaseOrderDelivery")).toEqual([
    { supplierShippingCost: 48.13 }
  ]);
  expect(await shipping("purchaseInvoiceDelivery")).toEqual([
    { supplierShippingCost: 48.13 }
  ]);
});

test("a six-decimal unit price is refused on an order line and stores nothing; five decimals are stored as sent", async ({
  as,
  company
}) => {
  const { purchaseOrderId } = await documents(company);
  const create = (supplierUnitPrice: number) =>
    purchasing.createPurchaseOrderLine(as.employee(PURCHASING), {
      ...orderLine(company, purchaseOrderId),
      supplierUnitPrice
    });

  const refused = await create(0.223229);
  expect(refused.error).toMatchObject({ category: "validation" });
  // The refusal names the field and the limit.
  expect(refused.error?.message).toMatch(/supplierUnitPrice/);
  expect(refused.error?.message).toMatch(/5 decimal places/);
  expect(await storedOrderLines(company)).toEqual([]);

  expect((await create(0.22323)).error).toBeNull();
  const [line] = await storedOrderLines(company);
  expect(line).toMatchObject({ supplierUnitPrice: 0.22323 });

  const edited = await purchasing.updatePurchaseOrderLine(
    as.employee(PURCHASING),
    {
      ...orderLine(company, purchaseOrderId),
      id: line!.id,
      supplierUnitPrice: 0.276378
    }
  );
  expect(edited.error).toMatchObject({ category: "validation" });
  expect(await storedOrderLines(company)).toMatchObject([
    { supplierUnitPrice: 0.22323 }
  ]);
});

test("a six-decimal unit price is refused on an invoice line and stores nothing; five decimals are stored as sent", async ({
  as,
  company
}) => {
  const { invoiceId } = await documents(company);
  const create = (supplierUnitPrice: number) =>
    invoicing.createPurchaseInvoiceLine(as.employee(INVOICING), {
      ...invoiceLine(company, invoiceId),
      supplierUnitPrice
    });

  const refused = await create(0.223229);
  expect(refused.error).toMatchObject({ category: "validation" });
  expect(refused.error?.message).toMatch(/supplierUnitPrice/);
  expect(refused.error?.message).toMatch(/5 decimal places/);
  expect(await storedInvoiceLines(company)).toEqual([]);

  expect((await create(0.22323)).error).toBeNull();
  const [line] = await storedInvoiceLines(company);
  expect(line).toMatchObject({ supplierUnitPrice: 0.22323 });

  const edited = await invoicing.updatePurchaseInvoiceLine(
    as.employee(INVOICING),
    {
      ...invoiceLine(company, invoiceId),
      id: line!.id,
      supplierUnitPrice: 0.276378
    }
  );
  expect(edited.error).toMatchObject({ category: "validation" });
  expect(await storedInvoiceLines(company)).toMatchObject([
    { supplierUnitPrice: 0.22323 }
  ]);
});

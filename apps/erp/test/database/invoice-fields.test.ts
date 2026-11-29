// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Runs against the local database and PostgREST; skipped without them. An
// invoice header's field names its own company's record, and is written on
// its own company's invoice.

import { describe, expect } from "vitest";
import {
  updatePurchaseInvoiceField,
  updateSalesInvoiceField
} from "~/modules/invoicing/invoicing.server";
import { type Fixture, seed, USER } from "./fixtures/always-post";
import { twoCompanyTest } from "./two-companies";

const INVOICING = { invoicing: ["view", "update"] } as const;

/** A Draft invoice of each side, and one of each record they can name. */
async function invoices(f: Fixture) {
  const id = (key: string) => `${f.prefix}-${key}`;
  const { companyId } = f;
  await seed(f, async (trx) => {
    await trx
      .insertInto("contact")
      .values({ id: id("person"), firstName: "Ada", companyId })
      .execute();
    await trx
      .insertInto("address")
      .values({ id: id("address"), companyId })
      .execute();
    for (const party of ["customer", "supplier"] as const) {
      const partyId = party === "customer" ? f.customerId : f.supplierId;
      await trx
        .insertInto(`${party}Location`)
        .values({
          id: id(`${party}-location`),
          [`${party}Id`]: partyId,
          addressId: id("address"),
          name: "Plant",
          companyId
        } as never)
        .execute();
      await trx
        .insertInto(`${party}Contact`)
        .values({
          id: id(`${party}-contact`),
          [`${party}Id`]: partyId,
          contactId: id("person"),
          companyId
        } as never)
        .execute();
    }
    await trx
      .insertInto("paymentTerm")
      .values({
        id: id("term"),
        name: "Net 30",
        daysDue: 30,
        daysDiscount: 0,
        discountPercentage: 0,
        calculationMethod: "Net",
        companyId,
        createdBy: USER
      })
      .execute();
    const interaction = await trx
      .insertInto("supplierInteraction")
      .values({ supplierId: f.supplierId, companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    for (const key of ["1", "2"]) {
      await trx
        .insertInto("salesInvoice")
        .values({
          id: id(`si-${key}`),
          invoiceId: `SI-${key}`,
          customerId: f.customerId,
          currencyCode: "USD",
          dateIssued: "2026-10-01",
          companyId,
          createdBy: USER
        })
        .execute();
    }
    await trx
      .insertInto("purchaseInvoice")
      .values({
        id: id("pi-1"),
        invoiceId: "PI-1",
        supplierId: f.supplierId,
        supplierInteractionId: interaction.id,
        currencyCode: "USD",
        dateIssued: "2026-10-01",
        companyId,
        createdBy: USER
      })
      .execute();
  });
  return {
    sales: id("si-1"),
    otherSales: id("si-2"),
    purchase: id("pi-1"),
    records: {
      customerId: f.customerId,
      invoiceCustomerId: f.customerId,
      invoiceCustomerContactId: id("customer-contact"),
      invoiceCustomerLocationId: id("customer-location"),
      supplierId: f.supplierId,
      invoiceSupplierId: f.supplierId,
      invoiceSupplierContactId: id("supplier-contact"),
      invoiceSupplierLocationId: id("supplier-location"),
      paymentTermId: id("term"),
      locationId: f.locationId
    }
  };
}

type Field = keyof Awaited<ReturnType<typeof invoices>>["records"];
type Ctx = Parameters<typeof updateSalesInvoiceField>[0];

const set = (
  ctx: Ctx,
  side: "sales" | "purchase",
  ids: string[],
  field: string,
  value: string | null
) =>
  side === "sales"
    ? updateSalesInvoiceField(ctx, { ids, field, value } as never)
    : updatePurchaseInvoiceField(ctx, { ids, field, value } as never);

const rowsOf = async (f: Fixture) =>
  Object.fromEntries(
    [
      ...(await f.db
        .selectFrom("salesInvoice")
        .selectAll()
        .where("companyId", "=", f.companyId)
        .execute()),
      ...(await f.db
        .selectFrom("purchaseInvoice")
        .selectAll()
        .where("companyId", "=", f.companyId)
        .execute())
    ].map(({ updatedAt: _, ...row }) => [
      row.id,
      row as Record<string, unknown>
    ])
  );

describe("an invoice header's field", () => {
  twoCompanyTest("names its own company's record, never another's", async ({ ours, theirs, as }) => {
    const our = await invoices(ours);
    const their = await invoices(theirs);
    const ctx = as.employee(INVOICING);
    const fields: ["sales" | "purchase", Field][] = [
      ["sales", "customerId"],
      ["sales", "invoiceCustomerId"],
      ["sales", "invoiceCustomerContactId"],
      ["sales", "invoiceCustomerLocationId"],
      ["sales", "paymentTermId"],
      ["sales", "locationId"],
      ["purchase", "supplierId"],
      ["purchase", "invoiceSupplierId"],
      ["purchase", "invoiceSupplierContactId"],
      ["purchase", "invoiceSupplierLocationId"],
      ["purchase", "paymentTermId"]
    ];
    const before = await rowsOf(ours);

    for (const [side, field] of fields) {
      const foreign = await set(ctx, side, [our[side]], field, their.records[field]);
      expect(foreign.error?.category, `${side} ${field}`).toBe("notFound");
    }
    expect(await rowsOf(ours)).toEqual(before);

    for (const [side, field] of fields) {
      const own = await set(ctx, side, [our[side]], field, our.records[field]);
      expect(own.error, `${side} ${field}`).toBeNull();
      expect((await rowsOf(ours))[our[side]]![field]).toBe(our.records[field]);
    }
  });

  twoCompanyTest("is written on this company's invoices, and refused when none was reached", async ({ ours, theirs, as }) => {
    const our = await invoices(ours);
    const their = await invoices(theirs);
    const ctx = as.employee(INVOICING);
    const before = await rowsOf(theirs);

    // A date a posted invoice still takes is written by the caller's client;
    // the fields only a Draft takes are written under a row lock.
    for (const [side, field, value] of [
      ["sales", "datePaid", "2026-11-02"],
      ["purchase", "datePaid", "2026-11-02"],
      ["sales", "customerReference", "PO-9"],
      ["purchase", "supplierReference", "PO-9"]
    ] as const) {
      const reached = await set(ctx, side, [our[side], their[side]], field, value);
      expect(reached, field).toEqual({ data: { ids: [our[side]] }, error: null });
      const none = await set(ctx, side, [their[side]], field, value);
      expect(none.error?.category, field).toBe("notFound");
    }
    expect(await rowsOf(theirs)).toEqual(before);
  });

  // Each due date follows its own.
  twoCompanyTest("sets the issue date or payment term on one invoice at a time", async ({ ours, as }) => {
    const our = await invoices(ours);
    const before = await rowsOf(ours);

    for (const [field, value] of [
      ["dateIssued", "2026-11-01"],
      ["paymentTermId", our.records.paymentTermId]
    ]) {
      const result = await set(
        as.employee(INVOICING),
        "sales",
        [our.sales, our.otherSales],
        field!,
        value!
      );
      expect(result.error?.category).toBe("validation");
    }
    expect(await rowsOf(ours)).toEqual(before);
  });

  twoCompanyTest("is not cleared where the invoice needs it", async ({ ours, as }) => {
    const our = await invoices(ours);
    const before = await rowsOf(ours);

    for (const [field, value] of [
      ["customerId", null],
      ["invoiceCustomerId", ""],
      // The panel's date is required; a cleared one would keep its due date.
      ["dateIssued", ""]
    ] as const) {
      const result = await set(
        as.employee(INVOICING),
        "sales",
        [our.sales],
        field,
        value
      );
      expect(result.error?.category, field).toBe("validation");
    }
    expect(await rowsOf(ours)).toEqual(before);
  });
});

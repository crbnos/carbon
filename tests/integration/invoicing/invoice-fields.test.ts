// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An
// invoice header's field names its own company's record, and is written on
// its own company's invoice.

import { errorIn, expectOk, expectRefusal } from "@carbon/testing/result";
import { type Company, seed, USER } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { describe } from "vitest";
import {
  updatePurchaseInvoiceField,
  updateSalesInvoiceField
} from "~/modules/invoicing/invoicing.server";

const INVOICING = { invoicing: ["view", "update"] } as const;

/** A Draft invoice of each side, and one of each record they can name. */
async function invoices(company: Company) {
  const id = (key: string) => `${company.prefix}-${key}`;
  const { companyId } = company;
  await seed(company, async (trx) => {
    await trx
      .insertInto("contact")
      .values({ id: id("person"), firstName: "Ada", companyId })
      .execute();
    await trx
      .insertInto("address")
      .values({ id: id("address"), companyId })
      .execute();
    for (const party of ["customer", "supplier"] as const) {
      const partyId =
        party === "customer" ? company.customerId : company.supplierId;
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
      .values({ supplierId: company.supplierId, companyId })
      .returning("id")
      .executeTakeFirstOrThrow();
    for (const key of ["1", "2"]) {
      await trx
        .insertInto("salesInvoice")
        .values({
          id: id(`si-${key}`),
          invoiceId: `SI-${key}`,
          customerId: company.customerId,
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
        supplierId: company.supplierId,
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
      customerId: company.customerId,
      invoiceCustomerId: company.customerId,
      invoiceCustomerContactId: id("customer-contact"),
      invoiceCustomerLocationId: id("customer-location"),
      supplierId: company.supplierId,
      invoiceSupplierId: company.supplierId,
      invoiceSupplierContactId: id("supplier-contact"),
      invoiceSupplierLocationId: id("supplier-location"),
      paymentTermId: id("term"),
      locationId: company.locationId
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

const rowsOf = async (company: Company) =>
  Object.fromEntries(
    [
      ...(await company.db
        .selectFrom("salesInvoice")
        .selectAll()
        .where("companyId", "=", company.companyId)
        .execute()),
      ...(await company.db
        .selectFrom("purchaseInvoice")
        .selectAll()
        .where("companyId", "=", company.companyId)
        .execute())
    ].map(({ updatedAt: _, ...row }) => [
      row.id,
      row as Record<string, unknown>
    ])
  );

describe("an invoice header's field", () => {
  test("names its own company's record, never another's", async ({
    as,
    company,
    otherCompany
  }) => {
    const our = await invoices(company);
    const their = await invoices(otherCompany);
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
    const before = await rowsOf(company);

    for (const [side, field] of fields) {
      const foreign = await set(
        ctx,
        side,
        [our[side]],
        field,
        their.records[field]
      );
      expect(errorIn(foreign)?.category, `${side} ${field}`).toBe("notFound");
    }
    expect(await rowsOf(company)).toEqual(before);

    for (const [side, field] of fields) {
      const own = await set(ctx, side, [our[side]], field, our.records[field]);
      expect(errorIn(own), `${side} ${field}`).toBeNull();
      expect((await rowsOf(company))[our[side]]![field]).toBe(
        our.records[field]
      );
    }
  });

  test("is written on this company's invoices, and refused when none was reached", async ({
    as,
    company,
    otherCompany
  }) => {
    const our = await invoices(company);
    const their = await invoices(otherCompany);
    const ctx = as.employee(INVOICING);
    const before = await rowsOf(otherCompany);

    // A date a posted invoice still takes is written by the caller's client;
    // the fields only a Draft takes are written under a row lock.
    for (const [side, field, value] of [
      ["sales", "datePaid", "2026-11-02"],
      ["purchase", "datePaid", "2026-11-02"],
      ["sales", "customerReference", "PO-9"],
      ["purchase", "supplierReference", "PO-9"]
    ] as const) {
      const reached = await set(
        ctx,
        side,
        [our[side], their[side]],
        field,
        value
      );
      expect(expectOk(reached), field).toEqual({ ids: [our[side]] });
      const none = await set(ctx, side, [their[side]], field, value);
      expect(errorIn(none)?.category, field).toBe("notFound");
    }
    expect(await rowsOf(otherCompany)).toEqual(before);
  });

  // Each due date follows its own.
  test("sets the issue date or payment term on one invoice at a time", async ({
    as,
    company
  }) => {
    const our = await invoices(company);
    const before = await rowsOf(company);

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
      expect(expectRefusal(result).category).toBe("validation");
    }
    expect(await rowsOf(company)).toEqual(before);
  });

  test("is not cleared where the invoice needs it", async ({ as, company }) => {
    const our = await invoices(company);
    const before = await rowsOf(company);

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
      expect(errorIn(result)?.category, field).toBe("validation");
    }
    expect(await rowsOf(company)).toEqual(before);
  });
});

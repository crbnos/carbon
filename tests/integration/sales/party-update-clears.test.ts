// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// An API caller clears a customer's or supplier's field with null and keeps
// one by leaving it out, custom fields included. A contact's fields, which a
// transaction writes, are in contact-update.test.ts.

import { type Company, seed } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import { sql } from "kysely";
import {
  updateSupplier,
  updateSupplierLocation,
  updateSupplierPayment,
  updateSupplierShipping,
  updateSupplierTax
} from "~/modules/purchasing/purchasing.server";
import {
  updateCustomer,
  updateCustomerLocation,
  updateCustomerPayment,
  updateCustomerShipping,
  updateCustomerTax
} from "~/modules/sales/sales.server";

type Ctx = Parameters<typeof updateCustomer>[0];
type Row = Record<string, unknown>;

/** The rows a new customer and supplier get, a location of each and a payment
 *  term. */
async function parties(company: Company) {
  const { companyId, customerId, supplierId, prefix } = company;
  const termId = `${prefix}-term`;
  const address = {
    customer: `${prefix}-customer-address`,
    supplier: `${prefix}-supplier-address`
  };
  await seed(company, async (trx) => {
    await trx
      .insertInto("paymentTerm")
      .values({ id: termId, name: "Net 30", companyId, createdBy: "system" })
      .execute();
    for (const table of [
      "customerPayment",
      "customerShipping",
      "customerTax"
    ] as const) {
      await trx
        .insertInto(table)
        .values({ customerId, companyId })
        .onConflict((oc) => oc.doNothing())
        .execute();
    }
    for (const table of [
      "supplierPayment",
      "supplierShipping",
      "supplierTax"
    ] as const) {
      await trx
        .insertInto(table)
        .values({ supplierId, companyId })
        .onConflict((oc) => oc.doNothing())
        .execute();
    }
    await trx
      .insertInto("address")
      .values([
        { id: address.customer, companyId },
        { id: address.supplier, companyId }
      ])
      .execute();
    await trx
      .insertInto("customerLocation")
      .values({
        addressId: address.customer,
        name: "Plant",
        customerId,
        companyId
      })
      .execute();
    await trx
      .insertInto("supplierLocation")
      .values({
        addressId: address.supplier,
        name: "Plant",
        supplierId,
        companyId
      })
      .execute();
  });
  return { customerId, supplierId, termId, address };
}

type Parties = Awaited<ReturnType<typeof parties>>;

type Case = {
  /** Sends `fields` through the operation. */
  update: (ctx: Ctx, p: Parties, fields: Row) => Promise<unknown>;
  table: string;
  key: (p: Parties) => [column: string, id: string];
  cleared: [column: string, value: (p: Parties) => string];
  kept: (p: Parties) => Row;
};

const customFields = { grade: "A" };
const incoterms = {
  cleared: ["incoterm", () => "FOB"],
  kept: () => ({ incotermLocation: "Austin" })
} satisfies Partial<Case>;
const taxIds = {
  cleared: ["taxId", () => "12-345"],
  kept: () => ({ vatNumber: "DE123" })
} satisfies Partial<Case>;
const places = {
  cleared: ["countryCode", () => "US"],
  kept: () => ({ city: "Austin" })
} satisfies Partial<Case>;

const CASES: Record<string, Case> = {
  updateCustomer: {
    update: (ctx, p, fields) =>
      updateCustomer(ctx, {
        id: p.customerId,
        name: "Acme",
        taxPercent: 0,
        ...fields
      }),
    table: "customer",
    key: (p) => ["id", p.customerId],
    cleared: ["website", () => "https://example.com"],
    kept: () => ({ currencyCode: "USD", customFields })
  },
  updateSupplier: {
    update: (ctx, p, fields) =>
      updateSupplier(ctx, { id: p.supplierId, name: "Acme", ...fields }),
    table: "supplier",
    key: (p) => ["id", p.supplierId],
    cleared: ["supplierStatus", () => "Active"],
    kept: () => ({ website: "https://example.com", customFields })
  },
  updateCustomerPayment: {
    update: (ctx, p, fields) =>
      updateCustomerPayment(ctx, { customerId: p.customerId, ...fields }),
    table: "customerPayment",
    key: (p) => ["customerId", p.customerId],
    cleared: ["paymentTermId", (p) => p.termId],
    kept: (p) => ({ invoiceCustomerId: p.customerId })
  },
  updateSupplierPayment: {
    update: (ctx, p, fields) =>
      updateSupplierPayment(ctx, { supplierId: p.supplierId, ...fields }),
    table: "supplierPayment",
    key: (p) => ["supplierId", p.supplierId],
    cleared: ["paymentTermId", (p) => p.termId],
    kept: (p) => ({ invoiceSupplierId: p.supplierId, customFields })
  },
  updateCustomerShipping: {
    update: (ctx, p, fields) =>
      updateCustomerShipping(ctx, { customerId: p.customerId, ...fields }),
    table: "customerShipping",
    key: (p) => ["customerId", p.customerId],
    ...incoterms
  },
  updateSupplierShipping: {
    update: (ctx, p, fields) =>
      updateSupplierShipping(ctx, { supplierId: p.supplierId, ...fields }),
    table: "supplierShipping",
    key: (p) => ["supplierId", p.supplierId],
    ...incoterms
  },
  updateCustomerTax: {
    update: (ctx, p, fields) =>
      updateCustomerTax(ctx, { customerId: p.customerId, ...fields }),
    table: "customerTax",
    key: (p) => ["customerId", p.customerId],
    ...taxIds
  },
  updateSupplierTax: {
    update: (ctx, p, fields) =>
      updateSupplierTax(ctx, { supplierId: p.supplierId, ...fields }),
    table: "supplierTax",
    key: (p) => ["supplierId", p.supplierId],
    ...taxIds
  },
  updateCustomerLocation: {
    update: (ctx, p, address) =>
      updateCustomerLocation(ctx, {
        addressId: p.address.customer,
        name: "Plant",
        address
      }),
    table: "address",
    key: (p) => ["id", p.address.customer],
    ...places
  },
  updateSupplierLocation: {
    update: (ctx, p, address) =>
      updateSupplierLocation(ctx, {
        addressId: p.address.supplier,
        name: "Plant",
        address
      }),
    table: "address",
    key: (p) => ["id", p.address.supplier],
    ...places
  }
};

test.for(Object.entries(CASES))(
  "%s clears a field sent as null and keeps the ones left out",
  async ([, { update, table, key, cleared, kept }], { as, company }) => {
    const p = await parties(company);
    const [column, value] = cleared;
    const [keyColumn, id] = key(p);
    const read = async () => {
      const { rows } = await sql<Row>`
        SELECT * FROM ${sql.table(table)}
        WHERE ${sql.ref(keyColumn)} = ${id}
          AND "companyId" = ${company.companyId}`.execute(company.db);
      return rows[0];
    };
    expect(
      await update(as.system(), p, { ...kept(p), [column]: value(p) })
    ).toBeOk();
    expect(await read()).toMatchObject({ ...kept(p), [column]: value(p) });

    expect(await update(as.system(), p, { [column]: null })).toBeOk();

    expect(await read()).toMatchObject({ ...kept(p), [column]: null });
  }
);

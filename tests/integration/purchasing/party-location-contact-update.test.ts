// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A location's name and a contact's location are their own fields: an API
// caller that sends them without custom fields still has them saved. A
// supplier update reaches only a supplier's address, a customer update only
// a customer's: neither permission may rewrite the other's records.

import type { TwoCompanies } from "@tests/helpers/callers";
import { type Company, seed } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import {
  updateSupplierContact,
  updateSupplierLocation
} from "~/modules/purchasing/purchasing.server";
import {
  updateCustomerContact,
  updateCustomerLocation
} from "~/modules/sales/sales.server";

const SUPPLIERS = { "purchasing.suppliers": "all" } as const;
const CUSTOMERS = { "sales.customers": "all" } as const;

async function location(company: Company, party: "supplier" | "customer") {
  const addressId = `${company.prefix}-address-${party}`;
  const id = `${company.prefix}-${party}-location`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("address")
      .values({ id: addressId, companyId: company.companyId, city: "Leeds" })
      .execute();
    const row = {
      id,
      addressId,
      name: "Old name",
      companyId: company.companyId
    };
    await (party === "supplier"
      ? trx
          .insertInto("supplierLocation")
          .values({ ...row, supplierId: company.supplierId })
          .execute()
      : trx
          .insertInto("customerLocation")
          .values({ ...row, customerId: company.customerId })
          .execute());
  });
  return { id, addressId };
}

async function contact(company: Company, party: "supplier" | "customer") {
  const contactId = `${company.prefix}-${party}-contact`;
  await seed(company, async (trx) => {
    await trx
      .insertInto("contact")
      .values({
        id: contactId,
        companyId: company.companyId,
        firstName: "Pat",
        email: "pat@example.com"
      })
      .execute();
    await (party === "supplier"
      ? trx
          .insertInto("supplierContact")
          .values({
            contactId,
            supplierId: company.supplierId,
            companyId: company.companyId
          })
          .execute()
      : trx
          .insertInto("customerContact")
          .values({
            contactId,
            customerId: company.customerId,
            companyId: company.companyId
          })
          .execute());
  });
  return contactId;
}

const locationName = (
  company: Company,
  table: "supplierLocation" | "customerLocation",
  id: string
) =>
  company.db
    .selectFrom(table)
    .select("name")
    .where("id", "=", id)
    .executeTakeFirst();

const city = (company: Company, addressId: string) =>
  company.db
    .selectFrom("address")
    .select("city")
    .where("id", "=", addressId)
    .executeTakeFirst();

test("a supplier location's name and address are saved without custom fields", async ({
  company,
  as
}) => {
  const { id, addressId } = await location(company, "supplier");

  const result = await updateSupplierLocation(as.employee(SUPPLIERS), {
    addressId,
    name: "New name",
    address: { city: "York" }
  });

  expect(result).toBeOk({ id: addressId });
  expect(await locationName(company, "supplierLocation", id)).toEqual({
    name: "New name"
  });
  expect(await city(company, addressId)).toEqual({ city: "York" });
});

test("a customer location's name and address are saved without custom fields", async ({
  company,
  as
}) => {
  const { id, addressId } = await location(company, "customer");

  const result = await updateCustomerLocation(as.employee(CUSTOMERS), {
    addressId,
    name: "New name",
    address: { city: "York" }
  });

  expect(result).toBeOk({ id: addressId });
  expect(await locationName(company, "customerLocation", id)).toEqual({
    name: "New name"
  });
  expect(await city(company, addressId)).toEqual({ city: "York" });
});

const UPDATE_LOCATION = {
  supplier: (
    as: TwoCompanies["as"],
    addressId: string,
    address: Record<string, string>
  ) =>
    updateSupplierLocation(as.employee(SUPPLIERS), {
      addressId,
      name: "New name",
      address
    }),
  customer: (
    as: TwoCompanies["as"],
    addressId: string,
    address: Record<string, string>
  ) =>
    updateCustomerLocation(as.employee(CUSTOMERS), {
      addressId,
      name: "New name",
      address
    })
};

test.for(["supplier", "customer"] as const)(
  "a %s location update writes only the address fields it publishes",
  async (party, { company, as }) => {
    const { addressId } = await location(company, party);

    const result = await UPDATE_LOCATION[party](as, addressId, {
      city: "York",
      phone: "555 0100"
    });

    expect(result).toBeOk({ id: addressId });
    expect(
      await company.db
        .selectFrom("address")
        .select(["city", "phone"])
        .where("id", "=", addressId)
        .executeTakeFirst()
    ).toEqual({ city: "York", phone: null });
  }
);

test.for(["supplier", "customer"] as const)(
  "a %s location is renamed with an empty address",
  async (party, { company, as }) => {
    const { id, addressId } = await location(company, party);

    const result = await UPDATE_LOCATION[party](as, addressId, {});

    expect(result).toBeOk({ id: addressId });
    expect(await locationName(company, `${party}Location`, id)).toEqual({
      name: "New name"
    });
    expect(await city(company, addressId)).toEqual({ city: "Leeds" });
  }
);

test("a supplier location update cannot change a customer's address", async ({
  company,
  as
}) => {
  const { id, addressId } = await location(company, "customer");

  const result = await updateSupplierLocation(as.employee(SUPPLIERS), {
    addressId,
    name: "Hijacked",
    address: { city: "York" }
  });

  expect(result).toBeRefused({ category: "notFound" });
  expect(await locationName(company, "customerLocation", id)).toEqual({
    name: "Old name"
  });
  expect(await city(company, addressId)).toEqual({ city: "Leeds" });
});

test.for(["supplier", "customer"] as const)(
  "a %s contact's location is saved without custom fields",
  async (party, { company, as }) => {
    const { id: locationId } = await location(company, party);
    const contactId = await contact(company, party);
    const person = { firstName: "Pat", email: "pat@example.com" };

    const result =
      party === "supplier"
        ? await updateSupplierContact(as.employee(SUPPLIERS), {
            contactId,
            contact: person,
            supplierLocationId: locationId
          })
        : await updateCustomerContact(as.employee(CUSTOMERS), {
            contactId,
            contact: person,
            customerLocationId: locationId
          });

    expect(result).toBeOk({ id: contactId });
    const link =
      party === "supplier"
        ? await company.db
            .selectFrom("supplierContact")
            .select("supplierLocationId as locationId")
            .where("contactId", "=", contactId)
            .executeTakeFirst()
        : await company.db
            .selectFrom("customerContact")
            .select("customerLocationId as locationId")
            .where("contactId", "=", contactId)
            .executeTakeFirst();
    expect(link).toEqual({ locationId });
  }
);

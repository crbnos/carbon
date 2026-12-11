// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// A location's name and a contact's location are their own fields. An API
// caller that sends them without custom fields must still have them saved,
// not get a success for a change that was dropped.

import { type Company, seed } from "@tests/helpers/company";
import { expect, test } from "@tests/helpers/test";
import {
  updateSupplierContact,
  updateSupplierLocation
} from "~/modules/purchasing/purchasing.service";
import { updateCustomerLocation } from "~/modules/sales/sales.service";

async function address(company: Company, key: string) {
  const id = `${company.prefix}-address-${key}`;
  await seed(company, (trx) =>
    trx
      .insertInto("address")
      .values({ id, companyId: company.companyId, city: "Leeds" })
      .execute()
  );
  return id;
}

async function supplierLocation(company: Company, key: string) {
  const addressId = await address(company, key);
  const id = `${company.prefix}-supplier-location-${key}`;
  await seed(company, (trx) =>
    trx
      .insertInto("supplierLocation")
      .values({
        id,
        addressId,
        name: "Old name",
        supplierId: company.supplierId,
        companyId: company.companyId
      })
      .execute()
  );
  return { id, addressId };
}

test("a supplier location's name is saved without custom fields", async ({
  company,
  client
}) => {
  const { id, addressId } = await supplierLocation(company, "rename");

  const result = await updateSupplierLocation(client, {
    addressId,
    name: "New name",
    address: { city: "York" }
  });

  expect(result.error).toBeNull();
  expect(
    await company.db
      .selectFrom("supplierLocation")
      .select("name")
      .where("id", "=", id)
      .executeTakeFirst()
  ).toEqual({ name: "New name" });
});

test("a customer location's name is saved without custom fields", async ({
  company,
  client
}) => {
  const addressId = await address(company, "customer");
  const id = `${company.prefix}-customer-location`;
  await seed(company, (trx) =>
    trx
      .insertInto("customerLocation")
      .values({
        id,
        addressId,
        name: "Old name",
        customerId: company.customerId,
        companyId: company.companyId
      })
      .execute()
  );

  const result = await updateCustomerLocation(client, {
    addressId,
    name: "New name",
    address: { city: "York" }
  });

  expect(result.error).toBeNull();
  expect(
    await company.db
      .selectFrom("customerLocation")
      .select("name")
      .where("id", "=", id)
      .executeTakeFirst()
  ).toEqual({ name: "New name" });
});

test("a supplier contact's location is saved without custom fields", async ({
  company,
  client
}) => {
  const { id: locationId } = await supplierLocation(company, "contact");
  const contactId = `${company.prefix}-contact`;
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
    await trx
      .insertInto("supplierContact")
      .values({
        contactId,
        supplierId: company.supplierId,
        companyId: company.companyId
      })
      .execute();
  });

  const result = await updateSupplierContact(client, {
    contactId,
    companyId: company.companyId,
    contact: { firstName: "Pat", email: "pat@example.com" },
    supplierLocationId: locationId
  });

  expect(result.error).toBeNull();
  expect(
    await company.db
      .selectFrom("supplierContact")
      .select("supplierLocationId")
      .where("contactId", "=", contactId)
      .executeTakeFirst()
  ).toEqual({ supplierLocationId: locationId });
});

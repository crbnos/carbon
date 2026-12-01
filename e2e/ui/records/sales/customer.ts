// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  defineRecord,
  faker,
  form,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type {
  customerContactValidator,
  customerLocationValidator,
  customerValidator
} from "~/modules/sales/sales.models";
import {
  address,
  employee,
  listedLocation,
  oneOf,
  person,
  website
} from "../made-up.ts";

type CustomerInput = TestFormInput<typeof customerValidator>;

const newCustomer = form<CustomerInput>("customer");
const newLocation =
  form<TestFormInput<typeof customerLocationValidator>>("customer.location");
const newContact =
  form<TestFormInput<typeof customerContactValidator>>("customer.contact");

export const customer = defineRecord({
  name: "customer",

  /** With one location, and one contact there. */
  async create(context, input: CustomerInput = {}) {
    const { app, ui, db, company } = context;
    const customer = {
      name: unique(faker.company.name()),
      customerStatusId: "Active",
      customerTypeId: await oneOf(
        db
          .selectFrom("customerType")
          .where("companyId", "=", company.id)
          .select("name")
      ),
      accountManagerId: await employee(context),
      website: website(),
      ...input
    };
    await app.open("/x/customer/new");
    await ui.save(newCustomer, customer);
    const made = await db
      .selectFrom("customer")
      .where("name", "=", customer.name)
      .where("companyId", "=", company.id)
      .select("id")
      .executeTakeFirstOrThrow();

    const location = { name: faker.location.city(), ...address() };
    await app.open(`/x/customer/${made.id}/locations/new`);
    await ui.save(newLocation, location);

    const contact = person();
    await app.open(`/x/customer/${made.id}/contacts/new`);
    await ui.save(newContact, {
      ...contact,
      customerLocationId: listedLocation(location.name, location)
    });

    return {
      id: made.id,
      name: customer.name,
      /** As the pickers list them. */
      location: listedLocation(location.name, location),
      contact: `${contact.firstName} ${contact.lastName}`,
      entered: {
        customer,
        location,
        contact: { ...contact, location: location.name }
      }
    };
  },

  actions: () => ({}),

  questions: (customer, { db, company }) => ({
    /** What was saved of what was `entered`. */
    async saved() {
      return {
        customer: await db
          .selectFrom("customer")
          .innerJoin(
            "customerStatus as status",
            "status.id",
            "customer.customerStatusId"
          )
          .innerJoin(
            "customerType as type",
            "type.id",
            "customer.customerTypeId"
          )
          .innerJoin(
            "user as manager",
            "manager.id",
            "customer.accountManagerId"
          )
          .where("customer.id", "=", customer.id)
          .where("customer.companyId", "=", company.id)
          .select([
            "customer.name",
            "customer.website",
            "status.name as customerStatusId",
            "type.name as customerTypeId",
            "manager.fullName as accountManagerId"
          ])
          .executeTakeFirstOrThrow(),
        location: await db
          .selectFrom("customerLocation as location")
          .innerJoin("address", "address.id", "location.addressId")
          .innerJoin("country", "country.alpha2", "address.countryCode")
          .where("location.customerId", "=", customer.id)
          .select([
            "location.name",
            "address.addressLine1",
            "address.addressLine2",
            "address.city",
            "address.stateProvince",
            "address.postalCode",
            "country.name as countryCode"
          ])
          .executeTakeFirstOrThrow(),
        contact: await db
          .selectFrom("customerContact as at")
          .innerJoin("contact", "contact.id", "at.contactId")
          .innerJoin(
            "customerLocation as location",
            "location.id",
            "at.customerLocationId"
          )
          .where("at.customerId", "=", customer.id)
          .select([
            "contact.email",
            "contact.firstName",
            "contact.lastName",
            "contact.title",
            "contact.mobilePhone",
            "contact.homePhone",
            "contact.workPhone",
            "contact.notes",
            "location.name as location"
          ])
          .executeTakeFirstOrThrow()
      };
    }
  })
});

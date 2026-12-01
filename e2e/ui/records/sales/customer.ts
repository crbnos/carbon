// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  defineRecord,
  faker,
  form,
  row,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type {
  customerContactValidator,
  customerLocationValidator,
  customerValidator
} from "~/modules/sales/sales.models";
import { address, listedLocation, oneOf, person, website } from "../made-up.ts";

type CustomerInput = TestFormInput<typeof customerValidator>;

const newCustomer = form<CustomerInput>("customer");
const newLocation =
  form<TestFormInput<typeof customerLocationValidator>>("customer.location");
const newContact =
  form<TestFormInput<typeof customerContactValidator>>("customer.contact");

export const customer = defineRecord({
  name: "customer",

  /** With one location, and one contact there. */
  async create({ app, ui, db, company }, input: CustomerInput = {}) {
    const customer = {
      name: unique(faker.company.name()),
      customerStatusId: "Active",
      customerTypeId: await oneOf(
        db.from("customerType").select("name").eq("companyId", company.id)
      ),
      accountManagerId: await oneOf(
        db
          .from("employees")
          .select("name")
          .eq("active", true)
          .eq("companyId", company.id)
      ),
      website: website(),
      ...input
    };
    await app.open("/x/customer/new");
    await ui.save(newCustomer, customer);
    const made = await row(
      db
        .from("customer")
        .select("id")
        .eq("name", customer.name)
        .eq("companyId", company.id)
    );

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
    /** What the customer, its location and its contact hold of what was `entered`. */
    async saved() {
      const { name, status, type, manager, website } = await row(
        db
          .from("customer")
          .select(
            "name, website, status:customerStatus(name), type:customerType(name), manager:user!customer_accountManagerId_fkey(fullName)"
          )
          .eq("id", customer.id)
          .eq("companyId", company.id)
      );
      const location = await row(
        db
          .from("customerLocation")
          .select(
            "name, address!inner(addressLine1, addressLine2, city, stateProvince, postalCode, country(name))"
          )
          .eq("customerId", customer.id)
      );
      const contact = await row(
        db
          .from("customerContact")
          .select(
            "location:customerLocation(name), contact(email, firstName, lastName, title, mobilePhone, homePhone, workPhone, notes)"
          )
          .eq("customerId", customer.id)
      );
      return {
        customer: {
          name,
          customerStatusId: status?.name,
          customerTypeId: type?.name,
          accountManagerId: manager?.fullName?.trim(),
          website
        },
        location: {
          name: location.name,
          addressLine1: location.address.addressLine1,
          addressLine2: location.address.addressLine2,
          city: location.address.city,
          stateProvince: location.address.stateProvince,
          postalCode: location.address.postalCode,
          countryCode: location.address.country?.name
        },
        contact: { ...contact.contact, location: contact.location?.name }
      };
    }
  })
});

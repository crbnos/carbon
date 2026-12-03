// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  any,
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
import type { Context } from "../../context.ts";
import {
  address,
  addressLines,
  listedLocation,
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
  async create({ app, ui, setup }: Context, input: CustomerInput = {}) {
    // Made first: it opens a page of its own.
    const customerTypeId = await setup.customerType();
    await app.goto("/x/customer/new");
    const entered = await ui.save(newCustomer, {
      name: unique(faker.company.name()),
      customerStatusId: "Active",
      customerTypeId,
      accountManagerId: any,
      website: website(),
      ...input
    });
    const id = await ui.recordId("customer");

    const location = { name: faker.location.city(), ...address() };
    await app.goto(`/x/customer/${id}/locations/new`);
    await ui.save(newLocation, location);

    await app.goto(`/x/customer/${id}/contacts/new`);
    const contact = await ui.save(newContact, {
      ...person(),
      customerLocationId: listedLocation(location.name, location)
    });

    return {
      id,
      name: entered.name ?? "",
      /** As the pickers list them. */
      location: listedLocation(location.name, location),
      contact: `${contact.firstName} ${contact.lastName}`,
      entered: { customer: entered, location, contact }
    };
  },

  actions: (customer, { app, ui }) => ({
    /** What its pages must show. */
    assert: {
      /** Its page, its location's and its contact's show what was `entered`. */
      async matchesEntered() {
        await app.goto(`/x/customer/${customer.id}/details`);
        await ui.form("customer").shows(customer.entered.customer);
        await app.goto(`/x/customer/${customer.id}/locations`);
        const { location } = customer.entered;
        await ui.sees(location.name, ...addressLines(location));
        await app.goto(`/x/customer/${customer.id}/contacts`);
        await ui.named(customer.contact).click();
        await ui.form("customer.contact").shows(customer.entered.contact);
      }
    }
  })
});

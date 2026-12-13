// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  any,
  faker,
  form,
  type Made,
  TestRecord,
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

/** With one location, and one contact there. */
async function create({ app, ui, setup }: Context, input: CustomerInput = {}) {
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
}

export class Customer extends TestRecord<Made<typeof create>, Context> {
  static readonly recordName = "customer";
  static readonly create = create;

  /** What its pages must show. */
  readonly assert = {
    /** Its page, its location's and its contact's show what was `entered`. */
    matchesEntered: async () => {
      const { app, ui, made } = this;
      await app.goto(`/x/customer/${made.id}/details`);
      await ui.form("customer").shows(made.entered.customer);
      await app.goto(`/x/customer/${made.id}/locations`);
      const { location } = made.entered;
      await ui.sees(location.name, ...addressLines(location));
      await app.goto(`/x/customer/${made.id}/contacts`);
      await ui.named(made.contact).click();
      await ui.form("customer.contact").shows(made.entered.contact);
    }
  };
}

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
  customerLocationValidator,
  customerValidator
} from "~/modules/sales/sales.models";

type CustomerInput = TestFormInput<typeof customerValidator>;

const newCustomer = form<CustomerInput>("customer");
const newLocation =
  form<TestFormInput<typeof customerLocationValidator>>("customer.location");

export const customer = defineRecord({
  name: "customer",

  async create({ app, ui, db, company }, input: CustomerInput) {
    const name = input.name ?? unique(faker.company.name());
    await app.open("/x/customer/new");
    await ui.save(newCustomer, { ...input, name });
    const made = await row(
      db
        .from("customer")
        .select("id")
        .eq("name", name)
        .eq("companyId", company.id)
    );
    return { id: made.id, name };
  },

  actions: (customer, { app, ui }) => ({
    /** An address in the United States, which the demo company's rules ask for. */
    async addLocation(name: string) {
      await app.open(`/x/customer/${customer.id}/locations/new`);
      await ui.save(newLocation, { name, countryCode: "United States" });
      // With no street address, pickers list it by its name alone.
      return { name: `(${name})` };
    }
  }),

  questions: (customer, { db, company }) => ({
    header: () =>
      row(
        db
          .from("customer")
          .select("name, currencyCode")
          .eq("id", customer.id)
          .eq("companyId", company.id)
      )
  })
});

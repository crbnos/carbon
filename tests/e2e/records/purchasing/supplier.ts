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
  supplierContactValidator,
  supplierLocationValidator,
  supplierValidator
} from "~/modules/purchasing/purchasing.models";
import type { Context } from "../../context.ts";
import {
  address,
  addressLines,
  listedLocation,
  person,
  website
} from "../made-up.ts";

type SupplierInput = TestFormInput<typeof supplierValidator>;

const newSupplier = form<SupplierInput>("supplier");
const newLocation =
  form<TestFormInput<typeof supplierLocationValidator>>("supplier.location");
const newContact =
  form<TestFormInput<typeof supplierContactValidator>>("supplier.contact");

export const supplier = defineRecord({
  name: "supplier",

  /** With one location, and one contact there. */
  async create({ app, ui, setup }: Context, input: SupplierInput = {}) {
    // Made first: it opens a page of its own.
    const supplierTypeId = await setup.supplierType();
    await app.goto("/x/supplier/new");
    const entered = await ui.save(newSupplier, {
      name: unique(faker.company.name()),
      supplierStageId: any,
      supplierTypeId,
      accountManagerId: any,
      website: website(),
      ...input
    });
    const id = await ui.recordId("supplier");

    const location = { name: faker.location.city(), ...address() };
    await app.goto(`/x/supplier/${id}/locations/new`);
    await ui.save(newLocation, location);

    await app.goto(`/x/supplier/${id}/contacts/new`);
    const contact = await ui.save(newContact, {
      ...person(),
      supplierLocationId: listedLocation(location.name, location)
    });

    return {
      id,
      name: entered.name ?? "",
      /** As the pickers list them. */
      location: listedLocation(location.name, location),
      contact: `${contact.firstName} ${contact.lastName}`,
      entered: { supplier: entered, location, contact }
    };
  },

  actions: (supplier, { app, ui }) => ({
    /** Where the company requires supplier approval, asks for it. */
    async requestApproval() {
      await app.goto(`/x/supplier/${supplier.id}/details`);
      await ui
        .action("supplier.requestApproval")
        .tap({ waitForSubmission: true });
    },
    /** Approves the pending request, as an approver. */
    async approve() {
      await app.goto(`/x/supplier/${supplier.id}/details`);
      await ui.action("supplier.approve").tap();
      await ui.dialog("approval.decide").submit();
    },
    /** What its pages must show. */
    assert: {
      /** Pending, Active, Inactive or Rejected: only an Active supplier can be ordered from. */
      async hasStatus(status: string) {
        await app.goto(`/x/supplier/${supplier.id}/details`);
        await ui.form("supplier").shows({ supplierStatus: status });
      },
      /** Its page, its location's and its contact's show what was `entered`. */
      async matchesEntered() {
        await app.goto(`/x/supplier/${supplier.id}/details`);
        await ui.form("supplier").shows(supplier.entered.supplier);
        await app.goto(`/x/supplier/${supplier.id}/locations`);
        const { location } = supplier.entered;
        await ui.sees(location.name, ...addressLines(location));
        await app.goto(`/x/supplier/${supplier.id}/contacts`);
        await ui.named(supplier.contact).click();
        await ui.form("supplier.contact").shows(supplier.entered.contact);
      }
    }
  })
});

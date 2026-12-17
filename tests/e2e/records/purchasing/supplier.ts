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

/** With one location, and one contact there. */
async function create({ app, ui, setup }: Context, input: SupplierInput = {}) {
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
}

export class Supplier extends TestRecord<Made<typeof create>, Context> {
  static readonly recordName = "supplier";
  static readonly create = create;

  private get page() {
    return `/x/supplier/${this.made.id}/details`;
  }

  /** Where the company requires supplier approval, asks for it. */
  async requestApproval() {
    await this.app.goto(this.page);
    await this.ui
      .action("supplier.requestApproval")
      .tap({ waitForSubmission: true });
  }

  /** Approves the pending request, as an approver. */
  async approve() {
    await this.app.goto(this.page);
    await this.ui.action("supplier.approve").tap();
    await this.ui.dialog("approval.decide").submit();
  }

  /** What its pages must show. */
  readonly assert = {
    /** Pending, Active, Inactive or Rejected: only an Active supplier can be ordered from. */
    hasStatus: async (status: string) => {
      await this.app.goto(this.page);
      await this.ui.form("supplier").shows({ supplierStatus: status });
    },
    /** Its page, its location's and its contact's show what was `entered`. */
    matchesEntered: async () => {
      const { app, ui } = this;
      const { id, entered, contact } = this.made;
      await app.goto(this.page);
      await ui.form("supplier").shows(entered.supplier);
      await app.goto(`/x/supplier/${id}/locations`);
      const { location } = entered;
      await ui.sees(location.name, ...addressLines(location));
      await app.goto(`/x/supplier/${id}/contacts`);
      await ui.named(contact).click();
      await ui.form("supplier.contact").shows(entered.contact);
    }
  };
}

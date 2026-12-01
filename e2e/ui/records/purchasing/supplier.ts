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
  supplierContactValidator,
  supplierLocationValidator,
  supplierValidator
} from "~/modules/purchasing/purchasing.models";
import {
  address,
  employee,
  listedLocation,
  oneOf,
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
  async create(context, input: SupplierInput = {}) {
    const { app, ui, db, company } = context;
    const supplier = {
      name: unique(faker.company.name()),
      supplierStageId: await oneOf(
        db
          .selectFrom("supplierStage")
          .where("companyId", "=", company.id)
          .select("name")
      ),
      supplierTypeId: await oneOf(
        db
          .selectFrom("supplierType")
          .where("companyId", "=", company.id)
          .select("name")
      ),
      accountManagerId: await employee(context),
      website: website(),
      ...input
    };
    await app.open("/x/supplier/new");
    await ui.save(newSupplier, supplier);
    const made = await db
      .selectFrom("supplier")
      .where("name", "=", supplier.name)
      .where("companyId", "=", company.id)
      .select("id")
      .executeTakeFirstOrThrow();

    const location = { name: faker.location.city(), ...address() };
    await app.open(`/x/supplier/${made.id}/locations/new`);
    await ui.save(newLocation, location);

    const contact = person();
    await app.open(`/x/supplier/${made.id}/contacts/new`);
    await ui.save(newContact, {
      ...contact,
      supplierLocationId: listedLocation(location.name, location)
    });

    return {
      id: made.id,
      name: supplier.name,
      /** As the pickers list them. */
      location: listedLocation(location.name, location),
      contact: `${contact.firstName} ${contact.lastName}`,
      entered: {
        supplier,
        location,
        contact: { ...contact, location: location.name }
      }
    };
  },

  actions: (supplier, { app, ui }) => ({
    /** Where the company requires supplier approval, asks for it. */
    async requestApproval() {
      await app.open(`/x/supplier/${supplier.id}/details`);
      await ui
        .action("supplier.requestApproval")
        .tap({ waitForSubmission: true });
    },
    /** Approves the pending request, as an approver. */
    async approve() {
      await app.open(`/x/supplier/${supplier.id}/details`);
      await ui.action("supplier.approve").tap();
      await ui.dialog("approval.decide").submit();
    }
  }),

  questions: (supplier, { db, company }) => ({
    /** Pending, Active, Inactive or Rejected: only an Active supplier can be ordered from. */
    async status() {
      const found = await db
        .selectFrom("supplier")
        .where("id", "=", supplier.id)
        .where("companyId", "=", company.id)
        .select("supplierStatus")
        .executeTakeFirstOrThrow();
      return found.supplierStatus;
    },
    /** What was saved of what was `entered`. */
    async saved() {
      return {
        supplier: await db
          .selectFrom("supplier")
          .innerJoin(
            "supplierStage as stage",
            "stage.id",
            "supplier.supplierStageId"
          )
          .innerJoin(
            "supplierType as type",
            "type.id",
            "supplier.supplierTypeId"
          )
          .innerJoin(
            "user as manager",
            "manager.id",
            "supplier.accountManagerId"
          )
          .where("supplier.id", "=", supplier.id)
          .where("supplier.companyId", "=", company.id)
          .select([
            "supplier.name",
            "supplier.website",
            "stage.name as supplierStageId",
            "type.name as supplierTypeId",
            "manager.fullName as accountManagerId"
          ])
          .executeTakeFirstOrThrow(),
        location: await db
          .selectFrom("supplierLocation as location")
          .innerJoin("address", "address.id", "location.addressId")
          .innerJoin("country", "country.alpha2", "address.countryCode")
          .where("location.supplierId", "=", supplier.id)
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
          .selectFrom("supplierContact as at")
          .innerJoin("contact", "contact.id", "at.contactId")
          .innerJoin(
            "supplierLocation as location",
            "location.id",
            "at.supplierLocationId"
          )
          .where("at.supplierId", "=", supplier.id)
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

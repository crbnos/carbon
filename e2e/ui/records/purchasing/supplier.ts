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
  supplierContactValidator,
  supplierLocationValidator,
  supplierValidator
} from "~/modules/purchasing/purchasing.models";
import { address, listedLocation, oneOf, person, website } from "../made-up.ts";

type SupplierInput = TestFormInput<typeof supplierValidator>;

const newSupplier = form<SupplierInput>("supplier");
const newLocation =
  form<TestFormInput<typeof supplierLocationValidator>>("supplier.location");
const newContact =
  form<TestFormInput<typeof supplierContactValidator>>("supplier.contact");

export const supplier = defineRecord({
  name: "supplier",

  /** With one location, and one contact there. */
  async create({ app, ui, db, company }, input: SupplierInput = {}) {
    const supplier = {
      name: unique(faker.company.name()),
      supplierStageId: await oneOf(
        db.from("supplierStage").select("name").eq("companyId", company.id)
      ),
      supplierTypeId: await oneOf(
        db.from("supplierType").select("name").eq("companyId", company.id)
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
    await app.open("/x/supplier/new");
    await ui.save(newSupplier, supplier);
    const made = await row(
      db
        .from("supplier")
        .select("id")
        .eq("name", supplier.name)
        .eq("companyId", company.id)
    );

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
      const found = await row(
        db
          .from("supplier")
          .select("supplierStatus")
          .eq("id", supplier.id)
          .eq("companyId", company.id)
      );
      return found.supplierStatus;
    },
    /** What the supplier, its location and its contact hold of what was `entered`. */
    async saved() {
      const { name, stage, type, manager, website } = await row(
        db
          .from("supplier")
          .select(
            "name, website, stage:supplierStage(name), type:supplierType(name), manager:user!supplier_accountManagerId_fkey(fullName)"
          )
          .eq("id", supplier.id)
          .eq("companyId", company.id)
      );
      const location = await row(
        db
          .from("supplierLocation")
          .select(
            "name, address!inner(addressLine1, addressLine2, city, stateProvince, postalCode, country(name))"
          )
          .eq("supplierId", supplier.id)
      );
      const contact = await row(
        db
          .from("supplierContact")
          .select(
            "location:supplierLocation(name), contact(email, firstName, lastName, title, mobilePhone, homePhone, workPhone, notes)"
          )
          .eq("supplierId", supplier.id)
      );
      return {
        supplier: {
          name,
          supplierStageId: stage?.name,
          supplierTypeId: type?.name,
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

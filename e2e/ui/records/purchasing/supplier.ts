// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getRegistryId } from "@carbon/testing";
import {
  defineRecord,
  faker,
  type FormValues,
  row,
  unique
} from "@carbon/testing/helpers";
import type { supplierValidator } from "~/modules/purchasing/purchasing.models";

export const supplier = defineRecord({
  name: "supplier",

  async create(
    { app, ui, db, company },
    input: Pick<FormValues<typeof supplierValidator>, "name">
  ) {
    const name = input.name ?? unique(faker.company.name());
    await app.open("/x/supplier/new");
    await ui.fill<typeof supplierValidator>({ name });
    await ui.submit();
    const made = await row(
      db
        .from("supplier")
        .select("id")
        .eq("name", name)
        .eq("companyId", company.id)
    );
    return { id: made.id, name };
  },

  actions: (supplier, { app, ui }) => ({
    /** Where the company requires supplier approval, asks for it. */
    async requestApproval() {
      await app.open(`/x/supplier/${supplier.id}/details`);
      await ui
        .action(getRegistryId("supplier.requestApproval"))
        .tap({ waitForSubmission: true });
    },
    /** Approves the pending request, as an approver. */
    async approve() {
      await app.open(`/x/supplier/${supplier.id}/details`);
      await ui.action(getRegistryId("supplier.approve")).tap();
      await ui.dialog(getRegistryId("approval.decideDialog")).submit();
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
    }
  })
});

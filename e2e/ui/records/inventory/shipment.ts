// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineRecord } from "@carbon/testing/helpers";
import { journalOf } from "../journal.ts";
import { acknowledgeRules } from "../rule-violation.ts";

/** A shipment is started from its source document (`salesOrder.ship()`), not made on its own. */
export const shipment = defineRecord({
  name: "shipment",

  async create(): Promise<{ id: string }> {
    throw new Error("start a shipment from its sales order: salesOrder.ship()");
  },

  actions: (shipment, { app, ui, db, company }) => ({
    async post(options: { acknowledgeWarnings?: boolean } = {}) {
      await app.open(`/x/shipment/${shipment.id}/details`);
      await ui.action("shipment.post").tap();
      const confirm = ui.dialog("shipment.post");
      await confirm.submit();
      const stillOpen = confirm.action("submit").locator;
      await acknowledgeRules(
        ui,
        async () => !(await stillOpen.isVisible()),
        options
      );
    },

    /** Makes a draft invoice of what was shipped. */
    async invoice() {
      await app.open(`/x/shipment/${shipment.id}/details`);
      await ui.action("shipment.invoice").tap({ waitForSubmission: true });
      return db
        .selectFrom("salesInvoice")
        .where("shipmentId", "=", shipment.id)
        .where("companyId", "=", company.id)
        .select(["id", "customerId"])
        .executeTakeFirstOrThrow();
    }
  }),

  questions: (shipment, context) => ({
    async status() {
      const found = await context.db
        .selectFrom("shipment")
        .where("id", "=", shipment.id)
        .where("companyId", "=", context.company.id)
        .select("status")
        .executeTakeFirstOrThrow();
      return found.status;
    },
    lines: () =>
      context.db
        .selectFrom("shipmentLine")
        .where("shipmentId", "=", shipment.id)
        .where("companyId", "=", context.company.id)
        .select("shippedQuantity")
        .execute(),
    /** What the shipment put in the general ledger: account number to amount. */
    journal: () => journalOf(shipment.id, context)
  })
});

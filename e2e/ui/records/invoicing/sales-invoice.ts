// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineRecord, row } from "@carbon/testing/helpers";
import { journalOf } from "../journal.ts";

/** An invoice is made from a shipment (`shipment.invoice()`), not on its own. */
export const salesInvoice = defineRecord({
  name: "salesInvoice",

  async create(): Promise<{ id: string }> {
    throw new Error("make an invoice from its shipment: shipment.invoice()");
  },

  actions: (invoice, { app, ui }) => ({
    async post() {
      await app.open(`/x/sales-invoice/${invoice.id}/details`);
      await ui.action("salesInvoice.post").tap();
      await ui.dialog("salesInvoice.post").submit();
    }
  }),

  questions: (invoice, context) => ({
    header: () =>
      row(
        context.db
          .from("salesInvoice")
          .select("status, totalAmount, balance")
          .eq("id", invoice.id)
          .eq("companyId", context.company.id)
      ),
    /** What the invoice put in the general ledger: account number to amount. */
    journal: () => journalOf(invoice.id, context)
  })
});

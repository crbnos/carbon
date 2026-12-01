// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { defineRecord, row } from "@carbon/testing/helpers";
import { journalOf } from "../journal.ts";
import { newPayment, paymentInput } from "./payment.ts";

/** An invoice is made from its purchase order (`purchaseOrder.invoice()`), not on its own. */
export const purchaseInvoice = defineRecord({
  name: "purchaseInvoice",

  async create(): Promise<{ id: string; supplierId: string }> {
    throw new Error(
      "make an invoice from its purchase order: purchaseOrder.invoice()"
    );
  },

  actions: (invoice, { app, ui, db, company }) => ({
    async post() {
      await app.open(`/x/purchase-invoice/${invoice.id}/details`);
      await ui.action("purchaseInvoice.post").tap();
      await ui.dialog("purchaseInvoice.post").submit();
    },

    /** Starts a payment of what is owed. It stays a draft until posted. */
    async pay() {
      await app.open(`/x/purchase-invoice/${invoice.id}/details`);
      await ui.action("purchaseInvoice.pay").tap();
      await ui.save(newPayment, paymentInput());
      // The test's supplier is new, so this is its only payment.
      return row(
        db
          .from("payment")
          .select("id")
          .eq("supplierId", invoice.supplierId)
          .eq("companyId", company.id)
      );
    }
  }),

  questions: (invoice, context) => ({
    header: () =>
      row(
        context.db
          .from("purchaseInvoices")
          .select("status, balance")
          .eq("id", invoice.id)
          .eq("companyId", context.company.id)
      ),
    /** What the invoice put in the general ledger: account number to amount. */
    journal: () => journalOf(invoice.id, context)
  })
});

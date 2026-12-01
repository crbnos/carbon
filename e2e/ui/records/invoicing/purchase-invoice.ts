// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { bindRecord, defineRecord } from "@carbon/testing/helpers";
import { expectJournal } from "../journal.ts";
import { newPayment, payment, paymentInput } from "./payment.ts";

/** Made from its purchase order: `purchaseOrder.invoice()`. */
export const purchaseInvoice = defineRecord({
  name: "purchaseInvoice",

  actions: (invoice: { id: string }, context) => {
    const { app, ui } = context;
    return {
      async post() {
        await app.open(`/x/purchase-invoice/${invoice.id}/details`);
        await ui.action("purchaseInvoice.post").tap();
        await ui.dialog("purchaseInvoice.post").submit();
      },

      /** Starts a payment of what is owed. It stays a draft until posted. */
      async pay() {
        await app.open(`/x/purchase-invoice/${invoice.id}/details`);
        await ui.action("purchaseInvoice.pay").tap();
        const entered = await ui.save(newPayment, paymentInput());
        const id = await ui.recordId("payments");
        return bindRecord(payment, { id, entered }, context);
      },

      /** What its pages must show. */
      assert: {
        /** What it put in the general ledger, by account number. */
        hasJournal: (accounts: Parameters<typeof expectJournal>[2]) =>
          expectJournal(context, `/x/purchase-invoice/${invoice.id}`, accounts),
        async hasStatus(status: string) {
          await app.open(`/x/purchase-invoice/${invoice.id}`);
          await ui.text("record.status").shows(status);
        }
      }
    };
  }
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { bindRecord, defineRecord } from "@carbon/testing/helpers";
import { expectJournal } from "../journal.ts";
import { newPayment, payment, paymentInput } from "./payment.ts";

/** Made from its shipment: `shipment.invoice()`. */
export const salesInvoice = defineRecord({
  name: "salesInvoice",

  actions: (invoice: { id: string }, context) => {
    const { app, ui } = context;
    return {
      async post() {
        await app.goto(`/x/sales-invoice/${invoice.id}/details`);
        await ui.action("salesInvoice.post").tap();
        await ui.dialog("salesInvoice.post").submit();
      },

      /** Starts a payment of what is owed, or of `totalAmount`. It stays a
       *  draft until posted. */
      async pay(input: { totalAmount?: number } = {}) {
        await app.goto(`/x/sales-invoice/${invoice.id}/details`);
        const invoiceName = await ui.title();
        await ui.action("salesInvoice.pay").tap();
        const entered = await ui.save(newPayment, {
          ...paymentInput(),
          ...input
        });
        const id = await ui.recordId("payments");
        return bindRecord(
          payment,
          { id, entered, invoice: invoiceName },
          context
        );
      },

      /** What its pages must show. */
      assert: {
        /** What it put in the general ledger, by account number. */
        hasJournal: (accounts: Parameters<typeof expectJournal>[2]) =>
          expectJournal(context, `/x/sales-invoice/${invoice.id}`, accounts),
        async hasStatus(status: string) {
          await app.goto(`/x/sales-invoice/${invoice.id}`);
          await ui.status().sees(status);
        }
      }
    };
  }
});

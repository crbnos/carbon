// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { bindRecord, defineRecord } from "@carbon/testing/helpers";
import { salesInvoice } from "../invoicing/sales-invoice.ts";
import { expectJournal } from "../journal.ts";

/** Started from its source document: `salesOrder.ship()`. */
export const shipment = defineRecord({
  name: "shipment",

  actions: (shipment: { id: string }, context) => {
    const { app, ui } = context;
    return {
      async post() {
        await app.open(`/x/shipment/${shipment.id}/details`);
        await ui.action("shipment.post").tap();
        await ui.dialog("shipment.post").submit();
      },

      /** Makes a draft invoice of what was shipped. */
      async invoice() {
        await app.open(`/x/shipment/${shipment.id}/details`);
        await ui.action("shipment.invoice").tap({ waitForSubmission: true });
        const id = await ui.recordId("sales-invoice");
        return bindRecord(salesInvoice, { id }, context);
      },

      /** What its pages must show. */
      assert: {
        /** What it put in the general ledger, by account number. */
        hasJournal: (accounts: Parameters<typeof expectJournal>[2]) =>
          expectJournal(context, `/x/shipment/${shipment.id}`, accounts),
        async hasStatus(status: string) {
          await app.open(`/x/shipment/${shipment.id}`);
          await ui.text("record.status").shows(status);
        }
      }
    };
  }
});

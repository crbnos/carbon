// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { bindRecord, defineRecord, expect } from "@carbon/testing/helpers";
import { pdfText } from "../../pdf.ts";
import { salesInvoice } from "../invoicing/sales-invoice.ts";
import { expectJournal } from "../journal.ts";

/** Started from its source document: `salesOrder.ship()`. */
export const shipment = defineRecord({
  name: "shipment",

  actions: (shipment: { id: string }, context) => {
    const { app, ui } = context;
    return {
      async post() {
        await app.goto(`/x/shipment/${shipment.id}/details`);
        await ui.action("shipment.post").tap();
        await ui.dialog("shipment.post").submit();
      },

      /** Posts a contract's delivery, which asks the day it was delivered:
       *  today, as it opens. */
      async postDelivery() {
        await app.goto(`/x/shipment/${shipment.id}/details`);
        await ui.action("shipment.post").tap();
        await ui.dialog("shipment.post").sees("Delivered on");
        await ui.dialog("shipment.post").submit();
      },

      /** Ships the line of a batch part from its lot `batch`. */
      async shipFromLot(part: { readableId: string }, batch: string) {
        await app.goto(`/x/shipment/${shipment.id}/details`);
        await ui.type(`Batch number for ${part.readableId}`, batch);
      },

      /** Makes a draft invoice of what was shipped. */
      async invoice() {
        await app.goto(`/x/shipment/${shipment.id}/details`);
        await ui.action("shipment.invoice").tap({ waitForPage: true });
        const id = await ui.recordId("sales-invoice");
        return bindRecord(salesInvoice, { id }, context);
      },

      /** What its pages must show. */
      assert: {
        /** The PDF its documents offer (a packing slip, or a contract's
         *  receiving report) prints each of `texts`. */
        async prints(...texts: string[]) {
          await app.goto(`/x/shipment/${shipment.id}/details`);
          const file = await ui.openFile("Packing Slip PDF");
          expect(file.type).toContain("application/pdf");
          const printed = pdfText(file.body);
          for (const text of texts) expect(printed).toContain(text);
        },
        /** Its post stops on a warning that says these. */
        async warnsOnPost(...texts: (string | RegExp)[]) {
          await app.goto(`/x/shipment/${shipment.id}/details`);
          await ui.action("shipment.post").tap();
          await ui.dialog("shipment.post").submit();
          await ui.in("dialog").sees(...texts);
        },
        /** What it put in the general ledger, by account number. */
        hasJournal: (accounts: Parameters<typeof expectJournal>[2]) =>
          expectJournal(context, `/x/shipment/${shipment.id}`, accounts),
        async hasStatus(status: string) {
          await app.goto(`/x/shipment/${shipment.id}`);
          await ui.status().sees(status);
        }
      }
    };
  }
});

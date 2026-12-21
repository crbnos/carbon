// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { bindRecord, expect, TestRecord } from "@carbon/testing/helpers";
import { pdfText } from "../../pdf.ts";
import { SalesInvoice } from "../invoicing/sales-invoice.ts";
import { expectJournal } from "../journal.ts";

/** Started from its source document: `salesOrder.ship()`. */
export class Shipment extends TestRecord<{ id: string }> {
  static readonly recordName = "shipment";

  private get page() {
    return `/x/shipment/${this.made.id}/details`;
  }

  async post() {
    await this.app.goto(this.page);
    await this.ui.action("shipment.post").tap();
    await this.ui.dialog("shipment.post").submit();
  }

  /** Posts a sales order shipment as shipped on `date` (`YYYY-MM-DD`). */
  async postShippedOn(date: string) {
    const { ui } = this;
    await this.app.goto(this.page);
    await ui.action("shipment.post").tap();
    await ui.dialog("shipment.post").type("Shipped on", date);
    await ui.dialog("shipment.post").submit();
  }

  /** Posts a contract's delivery, which asks the day it was delivered:
   *  today, as it opens. */
  async postDelivery() {
    const { ui } = this;
    await this.app.goto(this.page);
    await ui.action("shipment.post").tap();
    await ui.dialog("shipment.post").sees("Delivered on");
    await ui.dialog("shipment.post").submit();
  }

  /** Ships the line of a batch part from its lot `batch`. */
  async shipFromLot(part: { readableId: string }, batch: string) {
    await this.app.goto(this.page);
    await this.ui.type(`Batch number for ${part.readableId}`, batch);
  }

  /** Makes a draft invoice of what was shipped. */
  async invoice() {
    await this.app.goto(this.page);
    await this.ui.action("shipment.invoice").tap({ waitForPage: true });
    const id = await this.ui.recordId("sales-invoice");
    return bindRecord(SalesInvoice, { id }, this.context);
  }

  /** What its pages must show. */
  readonly assert = {
    /** The PDF its documents offer (a packing slip, or a contract's
     *  receiving report) prints each of `texts`. */
    prints: async (...texts: string[]) => {
      await this.app.goto(this.page);
      const file = await this.ui.openFile("Packing Slip PDF");
      expect(file.type).toContain("application/pdf");
      const printed = pdfText(file.body);
      for (const text of texts) expect(printed).toContain(text);
    },
    /** Its post dialog says `warning` for a sales order shipment dated
     *  `flagged`, and drops it for one dated `clear`. */
    warnsForShipDate: async (
      flagged: string,
      clear: string,
      warning: string
    ) => {
      const { ui } = this;
      await this.app.goto(this.page);
      await ui.action("shipment.post").tap();
      const dialog = ui.dialog("shipment.post");
      await dialog.type("Shipped on", flagged);
      await dialog.sees(warning);
      await dialog.type("Shipped on", clear);
      await dialog.lacks(warning);
    },
    /** Its post stops on a warning that says these. */
    warnsOnPost: async (...texts: (string | RegExp)[]) => {
      const { ui } = this;
      await this.app.goto(this.page);
      await ui.action("shipment.post").tap();
      await ui.dialog("shipment.post").submit();
      await ui.in("dialog").sees(...texts);
    },
    /** What it put in the general ledger, by account number. */
    hasJournal: (accounts: Parameters<typeof expectJournal>[2]) =>
      expectJournal(this.context, `/x/shipment/${this.made.id}`, accounts),
    hasStatus: async (status: string) => {
      await this.app.goto(`/x/shipment/${this.made.id}`);
      await this.ui.status().sees(status);
    }
  };
}

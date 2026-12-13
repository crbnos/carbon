// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { bindRecord, TestRecord } from "@carbon/testing/helpers";
import { expectJournal } from "../journal.ts";
import { Inspection } from "../quality/inspection.ts";
import { StockTransfer } from "./stock-transfer.ts";

/** Started from its source document: `purchaseOrder.receive()`. */
export class Receipt extends TestRecord<{ id: string }> {
  static readonly recordName = "receipt";

  private get page() {
    return `/x/receipt/${this.made.id}/details`;
  }

  /** The serial numbers of a line's units, one box each. */
  async enterSerials(part: { readableId: string }, serials: string[]) {
    await this.app.goto(this.page);
    for (const [index, serial] of serials.entries()) {
      await this.ui.type(
        `Serial number ${index + 1} for ${part.readableId}`,
        serial
      );
    }
  }

  /** The batch number a line of a batch part is received as. */
  async enterBatch(part: { readableId: string }, batch: string) {
    await this.app.goto(this.page);
    await this.ui.type(`Batch number for ${part.readableId}`, batch);
  }

  /** Opens Import serial numbers on the receipt and picks a CSV of `csv`;
   *  the wizard stays open on its columns. */
  async chooseSerialFile(csv: string, name = "serials.csv") {
    await this.app.goto(this.page);
    await this.ui.press("Import serial numbers");
    await this.attachSerialFile(csv, name);
  }

  /** Picks a CSV of `csv` in the open import wizard. */
  async attachSerialFile(csv: string, name = "serials.csv") {
    await this.ui.in("dialog").attach("Choose a CSV file", {
      name,
      mimeType: "text/csv",
      buffer: Buffer.from(csv)
    });
  }

  /** Previews the file the wizard holds and applies it to the draft. The
   *  page is not left: what the receipt shows next is what Apply refreshed. */
  async applySerialFile() {
    const dialog = this.ui.in("dialog");
    await dialog.press("Preview", { saves: true });
    await dialog.press("Apply to draft", { saves: true });
    await this.ui.sees("Serial numbers applied to the receipt.");
  }

  /** Imports the serial numbers of a CSV of `csv` onto the draft. */
  async importSerials(csv: string, name?: string) {
    await this.chooseSerialFile(csv, name);
    await this.applySerialFile();
  }

  async post() {
    await this.app.goto(this.page);
    await this.ui.action("receipt.post").tap();
    await this.ui.dialog("receipt.post").submit();
  }

  /** Opens the inspection its posting started. */
  async inspect() {
    const { ui } = this;
    await this.app.goto(this.page);
    await ui.named("Inspection").click();
    const id = await ui.recordId("inspection");
    // Its number, as an issue's pickers list it.
    const readableId = await ui.title();
    return bindRecord(Inspection, { id, readableId }, this.context);
  }

  /** Starts a transfer of what may leave inspection to its own bins. */
  async putAway() {
    await this.app.goto(this.page);
    await this.ui.press("Put Away", { saves: true });
    const id = await this.ui.recordId("stock-transfer");
    return bindRecord(StockTransfer, { id }, this.context);
  }

  /** Undoes the receipt: what it put in stock and the ledger is reversed. */
  async void() {
    const { ui } = this;
    await this.app.goto(this.page);
    await ui.press("More options");
    await ui.press("Void");
    await ui.in("dialog").press("Void Receipt", { saves: true });
  }

  /** What its pages must show. */
  readonly assert = {
    /** Its void dialog refuses, saying `reason`. */
    cannotVoid: async (reason: string | RegExp) => {
      const { ui } = this;
      await this.app.goto(this.page);
      await ui.press("More options");
      await ui.press("Void");
      await ui.in("dialog").press("Void Receipt", { saves: true });
      await ui.in("dialog").sees("The receipt was not voided", reason);
    },
    /** Its lines go into this storage unit. */
    receivesInto: async (storageUnit: string) => {
      await this.app.goto(this.page);
      await this.ui.sees(storageUnit);
    },
    /** Its post dialog refuses, saying `reason`. */
    cannotPost: async (reason: string) => {
      await this.app.goto(this.page);
      await this.ui.action("receipt.post").tap();
      await this.ui.dialog("receipt.post").sees(reason);
    },
    /** What it put in the general ledger, by account number. */
    hasJournal: (accounts: Parameters<typeof expectJournal>[2]) =>
      expectJournal(this.context, `/x/receipt/${this.made.id}`, accounts),
    hasStatus: async (status: string) => {
      await this.app.goto(`/x/receipt/${this.made.id}`);
      await this.ui.status().sees(status);
    }
  };
}

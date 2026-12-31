// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  bindRecord,
  expect,
  form,
  type Made,
  type RecordContext,
  TestRecord,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type {
  purchaseInvoiceDeliveryValidator,
  purchaseInvoiceLineValidator,
  purchaseInvoiceValidator
} from "~/modules/invoicing/invoicing.models";
import { Receipt } from "../inventory/receipt.ts";
import { expectJournal } from "../journal.ts";
import { newPayment, Payment, paymentInput } from "./payment.ts";

const newInvoice =
  form<TestFormInput<typeof purchaseInvoiceValidator>>("purchaseInvoice");
type LineInput = TestFormInput<typeof purchaseInvoiceLineValidator>;
const newLine = form<LineInput>("purchaseInvoice.line");
const delivery = form<TestFormInput<typeof purchaseInvoiceDeliveryValidator>>(
  "purchaseInvoice.delivery"
);

async function create(
  { app, ui }: RecordContext,
  {
    supplier,
    paymentTermId = "Net 30"
  }: {
    supplier: { name: string; location: string; contact: string };
    /** Its terms, by name. */
    paymentTermId?: string;
  }
) {
  await app.goto("/x/purchase-invoice/new");
  await ui.save(newInvoice, {
    supplierId: supplier.name,
    supplierReference: unique("INV").replace(" ", "-"),
    invoiceSupplierLocationId: supplier.location,
    invoiceSupplierContactId: supplier.contact,
    // Not due today: an invoice past its due date reads Overdue, not Open.
    paymentTermId
  });
  return { id: await ui.recordId("purchase-invoice") };
}

/** Made from its purchase order (`purchaseOrder.invoice()`), or on its own. */
export class PurchaseInvoice extends TestRecord<Made<typeof create>> {
  static readonly recordName = "purchaseInvoice";
  static readonly create = create;

  private get details() {
    return `/x/purchase-invoice/${this.made.id}/details`;
  }

  async addLine({
    part,
    ...line
  }: Omit<LineInput, "itemId"> & { part: { readableId: string } }) {
    await this.app.goto(`/x/purchase-invoice/${this.made.id}/details`);
    await this.ui.press("Add Line Item");
    await this.ui.save(newLine, { itemId: part.readableId, ...line });
  }

  /** A line for a service: it receives no stock, so the invoice may post on
   *  a past date. */
  async addServiceLine({
    service,
    ...line
  }: Omit<LineInput, "itemId"> & { service: { name: string } }) {
    await this.app.goto(this.details);
    await this.ui.press("Add Line Item");
    await this.ui.save(newLine, { itemId: service.name, ...line });
  }

  /** Moves the posted invoice to another posting date (YYYY-MM-DD). */
  async changePostingDate(date: string) {
    const { ui } = this;
    await this.app.goto(this.details);
    await ui.press(`Actions for ${await ui.title()}`);
    await ui.press("Change Posting Date");
    const dialog = ui.dialog("purchaseInvoice.postingDate");
    await dialog.type("Posting Date", date);
    await dialog.submit();
  }

  /** Changes the price of the line of `part`. */
  async repriceLine(part: { readableId: string }, supplierUnitPrice: number) {
    await this.app.goto(this.details);
    await this.ui.named(part.readableId).click();
    await this.ui.save(newLine, { supplierUnitPrice });
  }

  /** What the supplier charges for shipping, apart from the lines. */
  async chargeShipping(supplierShippingCost: number) {
    await this.app.goto(this.details);
    await this.ui.save(delivery, { supplierShippingCost });
  }

  async post() {
    await this.app.goto(`/x/purchase-invoice/${this.made.id}/details`);
    await this.ui.action("purchaseInvoice.post").tap();
    await this.ui.dialog("purchaseInvoice.post").submit();
  }

  /** A tracked part without a purchase order opens its receipt for numbering. */
  async postForReceipt() {
    await this.post();
    const id = await this.ui.recordId("receipt");
    return bindRecord(Receipt, { id }, this.context);
  }

  /** Starts a payment of what is owed, or of `totalAmount`. It stays a
   *  draft until posted. */
  async pay(input: { totalAmount?: number } = {}) {
    const { ui } = this;
    await this.app.goto(`/x/purchase-invoice/${this.made.id}/details`);
    const invoiceName = await ui.title();
    await ui.action("purchaseInvoice.pay").tap();
    const entered = await ui.save(newPayment, {
      ...paymentInput(),
      ...input
    });
    const id = await ui.recordId("payments");
    return bindRecord(
      Payment,
      { id, entered, invoice: invoiceName },
      this.context
    );
  }

  async void() {
    const { ui } = this;
    await this.app.goto(this.details);
    // The menu is named for the record: "Actions for AP000002".
    await ui.press(`Actions for ${await ui.title()}`);
    await ui.press("Void");
    await ui.press("Void Invoice", { saves: true });
  }

  /** What its pages must show. */
  readonly assert = {
    /** What it put in the general ledger, by account number. */
    hasJournal: (accounts: Parameters<typeof expectJournal>[2]) =>
      expectJournal(
        this.context,
        `/x/purchase-invoice/${this.made.id}`,
        accounts
      ),
    /** Its ledger shows the move: a journal that takes it off `from` and one
     *  that books it on `to` (YYYY-MM-DD). */
    movedTo: async ({ from, to }: { from: string; to: string }) => {
      const { app, ui } = this;
      await app.goto(`/x/purchase-invoice/${this.made.id}`);
      const invoice = await ui.title();
      await app.goto(`/x/accounting/journals?search=${invoice}`);
      await ui.sees(
        `Posting date change Purchase Invoice ${invoice}`,
        from,
        to
      );
    },
    hasStatus: async (status: string) => {
      await this.app.goto(`/x/purchase-invoice/${this.made.id}`);
      await this.ui.status().sees(status);
    },
    /** What is left to pay: what a new payment of it starts from. */
    owes: async (totalAmount: number) => {
      await this.app.goto(this.details);
      await this.ui.action("purchaseInvoice.pay").tap();
      await this.ui.form("payment").shows({ totalAmount });
    },
    /** Offers no way to add a line, or change the line of `part` or the
     *  shipping cost: what it posted is what its journal booked. */
    cannotChange: async (part: { readableId: string }) => {
      const { ui } = this;
      await this.app.goto(this.details);
      await expect(ui.named("Add Line Item")).toBeDisabled();
      await expect(
        ui.form("purchaseInvoice.delivery").named("Save")
      ).toBeDisabled();
      await ui.named(part.readableId).click();
      await expect(
        ui.form("purchaseInvoice.line").named("Save")
      ).toBeDisabled();
    }
  };
}

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  bindRecord,
  defineRecord,
  expect,
  form,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type {
  purchaseInvoiceDeliveryValidator,
  purchaseInvoiceLineValidator,
  purchaseInvoiceValidator
} from "~/modules/invoicing/invoicing.models";
import { expectJournal } from "../journal.ts";
import { newPayment, payment, paymentInput } from "./payment.ts";

const newInvoice =
  form<TestFormInput<typeof purchaseInvoiceValidator>>("purchaseInvoice");
type LineInput = TestFormInput<typeof purchaseInvoiceLineValidator>;
const newLine = form<LineInput>("purchaseInvoice.line");
const delivery = form<TestFormInput<typeof purchaseInvoiceDeliveryValidator>>(
  "purchaseInvoice.delivery"
);

/** Made from its purchase order (`purchaseOrder.invoice()`), or on its own. */
export const purchaseInvoice = defineRecord({
  name: "purchaseInvoice",

  async create(
    { app, ui },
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
  },

  actions: (invoice, context) => {
    const { app, ui } = context;
    const details = `/x/purchase-invoice/${invoice.id}/details`;
    return {
      async addLine({
        part,
        ...line
      }: Omit<LineInput, "itemId"> & { part: { readableId: string } }) {
        await app.goto(`/x/purchase-invoice/${invoice.id}/details`);
        await ui.press("Add Line Item");
        await ui.save(newLine, { itemId: part.readableId, ...line });
      },

      /** Changes the price of the line of `part`. */
      async repriceLine(
        part: { readableId: string },
        supplierUnitPrice: number
      ) {
        await app.goto(details);
        await ui.named(part.readableId).click();
        await ui.save(newLine, { supplierUnitPrice });
      },

      /** What the supplier charges for shipping, apart from the lines. */
      async chargeShipping(supplierShippingCost: number) {
        await app.goto(details);
        await ui.save(delivery, { supplierShippingCost });
      },

      async post() {
        await app.goto(`/x/purchase-invoice/${invoice.id}/details`);
        await ui.action("purchaseInvoice.post").tap();
        await ui.dialog("purchaseInvoice.post").submit();
      },

      /** Starts a payment of what is owed, or of `totalAmount`. It stays a
       *  draft until posted. */
      async pay(input: { totalAmount?: number } = {}) {
        await app.goto(`/x/purchase-invoice/${invoice.id}/details`);
        const invoiceName = await ui.title();
        await ui.action("purchaseInvoice.pay").tap();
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

      async void() {
        await app.goto(details);
        // The menu is named for the record: "Actions for AP000002".
        await ui.press(`Actions for ${await ui.title()}`);
        await ui.press("Void");
        await ui.press("Void Invoice", { saves: true });
      },

      /** What its pages must show. */
      assert: {
        /** What it put in the general ledger, by account number. */
        hasJournal: (accounts: Parameters<typeof expectJournal>[2]) =>
          expectJournal(context, `/x/purchase-invoice/${invoice.id}`, accounts),
        async hasStatus(status: string) {
          await app.goto(`/x/purchase-invoice/${invoice.id}`);
          await ui.status().sees(status);
        },
        /** What is left to pay: what a new payment of it starts from. */
        async owes(totalAmount: number) {
          await app.goto(details);
          await ui.action("purchaseInvoice.pay").tap();
          await ui.form("payment").shows({ totalAmount });
        },
        /** Offers no way to add a line, or change the line of `part` or the
         *  shipping cost: what it posted is what its journal booked. */
        async cannotChange(part: { readableId: string }) {
          await app.goto(details);
          await expect(ui.named("Add Line Item")).toBeDisabled();
          await expect(
            ui.form("purchaseInvoice.delivery").named("Save")
          ).toBeDisabled();
          await ui.named(part.readableId).click();
          await expect(
            ui.form("purchaseInvoice.line").named("Save")
          ).toBeDisabled();
        }
      }
    };
  }
});

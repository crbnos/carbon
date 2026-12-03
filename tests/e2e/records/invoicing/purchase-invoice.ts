// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  bindRecord,
  defineRecord,
  form,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type {
  purchaseInvoiceLineValidator,
  purchaseInvoiceValidator
} from "~/modules/invoicing/invoicing.models";
import { expectJournal } from "../journal.ts";
import { newPayment, payment, paymentInput } from "./payment.ts";

const newInvoice =
  form<TestFormInput<typeof purchaseInvoiceValidator>>("purchaseInvoice");
type LineInput = TestFormInput<typeof purchaseInvoiceLineValidator>;
const newLine = form<LineInput>("purchaseInvoice.line");

/** Made from its purchase order (`purchaseOrder.invoice()`), or on its own. */
export const purchaseInvoice = defineRecord({
  name: "purchaseInvoice",

  async create(
    { app, ui },
    {
      supplier
    }: { supplier: { name: string; location: string; contact: string } }
  ) {
    await app.open("/x/purchase-invoice/new");
    await ui.save(newInvoice, {
      supplierId: supplier.name,
      supplierReference: unique("INV").replace(" ", "-"),
      invoiceSupplierLocationId: supplier.location,
      invoiceSupplierContactId: supplier.contact,
      // Not due today: an invoice past its due date reads Overdue, not Open.
      paymentTermId: "Net 30"
    });
    return { id: await ui.recordId("purchase-invoice") };
  },

  actions: (invoice, context) => {
    const { app, ui } = context;
    return {
      async addLine({
        part,
        ...line
      }: Omit<LineInput, "itemId"> & { part: { readableId: string } }) {
        await app.open(`/x/purchase-invoice/${invoice.id}/details`);
        await ui.press("Add Line Item");
        await ui.save(newLine, { itemId: part.readableId, ...line });
      },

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
          await ui.status().sees(status);
        }
      }
    };
  }
});

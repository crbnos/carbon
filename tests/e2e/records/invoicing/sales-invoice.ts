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
  salesInvoiceLineValidator,
  salesInvoiceValidator
} from "~/modules/invoicing/invoicing.models";
import { expectJournal } from "../journal.ts";
import { laterDate } from "../made-up.ts";
import type { Customer } from "../sales/sales-order.ts";
import { newPayment, payment, paymentInput } from "./payment.ts";

const newInvoice =
  form<TestFormInput<typeof salesInvoiceValidator>>("salesInvoice");
const newLine =
  form<TestFormInput<typeof salesInvoiceLineValidator>>("salesInvoice.line");

/** Made from its shipment (`shipment.invoice()`), or on its own. */
export const salesInvoice = defineRecord({
  name: "salesInvoice",

  /** A draft invoice to `customer`, from Headquarters. Left out: the invoice
   *  customer and currency, which the customer fills. */
  async create({ app, ui }, { customer }: { customer: Customer }) {
    await app.goto("/x/sales-invoice/new");
    await ui.save(newInvoice, {
      customerId: customer.name,
      customerReference: unique("PO").replace(" ", "-"),
      invoiceCustomerLocationId: customer.location,
      invoiceCustomerContactId: customer.contact,
      dateDue: laterDate(),
      paymentTermId: "Net 30",
      locationId: "Headquarters"
    });
    return { id: await ui.recordId("sales-invoice") };
  },

  actions: (invoice: { id: string }, context) => {
    const { app, ui } = context;
    const details = `/x/sales-invoice/${invoice.id}/details`;
    /** Voids it from its header's menu, whatever the answer. */
    const startToVoid = async () => {
      await app.goto(details);
      await ui.press(`Actions for ${await ui.title()}`);
      await ui.press("Void");
      await ui.press("Void Invoice", { saves: true });
    };
    return {
      /** Charges `quantity` of a service, by the name its picker lists. */
      async addLine(line: {
        service: string;
        quantity: number;
        unitPrice: number;
      }) {
        await app.goto(details);
        await ui.press("Add Line Item");
        await ui.save(newLine, {
          itemId: line.service,
          quantity: line.quantity,
          unitPrice: line.unitPrice
        });
      },

      /** Voids it: what it posted is reversed. */
      async void() {
        await startToVoid();
        await ui.sees("Sales invoice voided");
      },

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
        },
        /** The jobs server gives it `status` within a minute: a person
         *  opening the invoice again sees it. */
        async becomes(status: string) {
          await expect(async () => {
            await app.goto(`/x/sales-invoice/${invoice.id}`);
            await ui.status().sees(status);
          }).toPass({ timeout: 60_000 });
        },
        /** Voiding it is refused while a payment settles it. */
        async cannotVoidWhilePaid() {
          await startToVoid();
          await ui.sees(
            "Cannot void a sales invoice with payments or credits applied. Reverse them first."
          );
        },
        /** It has a line of `billed`, and none of `notBilled`. */
        async billsOnly(billed: string, notBilled: string) {
          await app.goto(`/x/sales-invoice/${invoice.id}/details`);
          await expect(ui.named(billed)).toBeVisible();
          await expect(ui.named(notBilled)).toHaveCount(0);
        },
        /** It bills `customer`, as its invoice customer, in `currency`. */
        async bills(customer: string, currency: string) {
          await app.goto(`/x/sales-invoice/${invoice.id}/details`);
          await expect(
            ui.named(`Edit Invoice Customer: ${customer}`)
          ).toBeVisible();
          await expect(ui.named(`Edit Currency: ${currency}`)).toBeVisible();
        }
      }
    };
  }
});

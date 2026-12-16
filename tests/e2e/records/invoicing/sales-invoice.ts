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
  salesInvoiceLineValidator,
  salesInvoiceValidator
} from "~/modules/invoicing/invoicing.models";
import { expectJournal } from "../journal.ts";
import { laterDate } from "../made-up.ts";
import type { Customer } from "../sales/sales-order.ts";
import { newPayment, Payment, paymentInput } from "./payment.ts";

const newInvoice =
  form<TestFormInput<typeof salesInvoiceValidator>>("salesInvoice");
const newLine =
  form<TestFormInput<typeof salesInvoiceLineValidator>>("salesInvoice.line");

/** A draft invoice to `customer`, from Headquarters. Left out: the invoice
 *  customer and currency, which the customer fills. */
async function create(
  { app, ui }: RecordContext,
  {
    customer,
    paymentTerm = "Net 30"
  }: { customer: Customer; paymentTerm?: string }
) {
  await app.goto("/x/sales-invoice/new");
  await ui.save(newInvoice, {
    customerId: customer.name,
    customerReference: unique("PO").replace(" ", "-"),
    invoiceCustomerLocationId: customer.location,
    invoiceCustomerContactId: customer.contact,
    dateDue: laterDate(),
    paymentTermId: paymentTerm,
    locationId: "Headquarters"
  });
  return { id: await ui.recordId("sales-invoice") };
}

/** Made from its shipment (`shipment.invoice()`), or on its own. */
export class SalesInvoice extends TestRecord<Made<typeof create>> {
  static readonly recordName = "salesInvoice";
  static readonly create = create;

  private get details() {
    return `/x/sales-invoice/${this.made.id}/details`;
  }

  /** Voids it from its header's menu, whatever the answer. */
  private async startToVoid() {
    const { ui } = this;
    await this.app.goto(this.details);
    await ui.press(`Actions for ${await ui.title()}`);
    await ui.press("Void");
    await ui.press("Void Invoice", { saves: true });
  }

  /** Charges `quantity` of a service, by the name its picker lists. */
  async addLine(line: {
    service: string;
    quantity: number;
    unitPrice: number;
  }) {
    await this.app.goto(this.details);
    await this.ui.press("Add Line Item");
    await this.ui.save(newLine, {
      itemId: line.service,
      quantity: line.quantity,
      unitPrice: line.unitPrice
    });
  }

  /** Voids it: what it posted is reversed. */
  async void() {
    await this.startToVoid();
    await this.ui.sees("Sales invoice voided");
  }

  async post() {
    await this.app.goto(`/x/sales-invoice/${this.made.id}/details`);
    await this.ui.action("salesInvoice.post").tap();
    await this.ui.dialog("salesInvoice.post").submit();
  }

  /** Starts a payment of what is owed, or of `totalAmount`. It stays a
   *  draft until posted. */
  async pay(input: { totalAmount?: number } = {}) {
    const { ui } = this;
    await this.app.goto(`/x/sales-invoice/${this.made.id}/details`);
    const invoiceName = await ui.title();
    await ui.action("salesInvoice.pay").tap();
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

  /** What its pages must show. */
  readonly assert = {
    /** What it put in the general ledger, by account number. */
    hasJournal: (
      accounts: Parameters<typeof expectJournal>[2],
      postedOn?: string
    ) =>
      expectJournal(
        this.context,
        `/x/sales-invoice/${this.made.id}`,
        accounts,
        postedOn
      ),
    hasStatus: async (status: string) => {
      await this.app.goto(`/x/sales-invoice/${this.made.id}`);
      await this.ui.status().sees(status);
    },
    /** The jobs server gives it `status` within a minute: a person
     *  opening the invoice again sees it. */
    becomes: async (status: string) => {
      await expect(async () => {
        await this.app.goto(`/x/sales-invoice/${this.made.id}`);
        await this.ui.status().sees(status);
      }).toPass({ timeout: 60_000 });
    },
    /** Voiding it is refused while a payment settles it. */
    cannotVoidWhilePaid: async () => {
      await this.startToVoid();
      await this.ui.sees(
        "Cannot void a sales invoice with payments or credits applied. Reverse them first."
      );
    },
    /** It has a line of `billed`, and none of `notBilled`. */
    billsOnly: async (billed: string, notBilled: string) => {
      await this.app.goto(`/x/sales-invoice/${this.made.id}/details`);
      await expect(this.ui.named(billed)).toBeVisible();
      await expect(this.ui.named(notBilled)).toHaveCount(0);
    },
    /** It bills `customer`, as its invoice customer, in `currency`. */
    bills: async (customer: string, currency: string) => {
      await this.app.goto(`/x/sales-invoice/${this.made.id}/details`);
      await expect(
        this.ui.named(`Edit Invoice Customer: ${customer}`)
      ).toBeVisible();
      await expect(this.ui.named(`Edit Currency: ${currency}`)).toBeVisible();
    }
  };
}

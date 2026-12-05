// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  any,
  bindRecord,
  expect,
  form,
  type Made,
  type RecordContext,
  TestRecord,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import { formatDate } from "@carbon/utils/date";
import type {
  salesOrderLineValidator,
  salesOrderValidator
} from "~/modules/sales/sales.models";
import { Shipment } from "../inventory/shipment.ts";
import { SalesInvoice } from "../invoicing/sales-invoice.ts";
import { laterDate } from "../made-up.ts";
import { Contract } from "./contract.ts";

type LineInput = TestFormInput<typeof salesOrderLineValidator>;

const newOrder = form<TestFormInput<typeof salesOrderValidator>>("salesOrder");
const newLine = form<LineInput>("salesOrder.line");

/** A customer, with what the pickers list of its location and contact. */
export interface Customer {
  name: string;
  location: string;
  contact: string;
}

/** A line of `part`, which the item picker lists by its part ID. */
export type SalesOrderLineInput = Omit<LineInput, "itemId"> & {
  part: { readableId: string };
};

async function create(
  { app, ui }: RecordContext,
  { customer }: { customer: Customer }
) {
  await app.goto("/x/sales-order/new");
  const entered = await ui.save(newOrder, {
    customerId: customer.name,
    customerReference: unique("PO").replace(" ", "-"),
    customerContactId: customer.contact,
    customerEngineeringContactId: customer.contact,
    customerLocationId: customer.location,
    requestedDate: laterDate(),
    promisedDate: laterDate(),
    salesPersonId: any
  });
  return { id: await ui.recordId("sales-order"), entered };
}

export class SalesOrder extends TestRecord<Made<typeof create>> {
  static readonly recordName = "salesOrder";
  static readonly create = create;

  private get page() {
    return `/x/sales-order/${this.made.id}/details`;
  }

  async addLine({ part, ...line }: SalesOrderLineInput) {
    await this.app.goto(this.page);
    // Opens the line form in a drawer; nothing is sent yet.
    await this.ui.action("salesOrder.addLine").tap();
    const entered = await this.ui.save(newLine, {
      itemId: part.readableId,
      requestedDate: laterDate(),
      promisedDate: laterDate(),
      ...line
    });
    return { part, entered };
  }

  /** Takes the earliest date its line can be promised for, as offered. */
  async promiseEarliest(part: { readableId: string }, earliest: string) {
    const { ui } = this;
    await this.app.goto(this.page);
    await ui.named(part.readableId).click();
    await ui.press(`Use ${formatDate(earliest)}`);
    await ui.form("salesOrder.line").submit();
  }

  /** Agrees the order with the customer: it can then be shipped. */
  async confirm() {
    await this.app.goto(this.page);
    await this.ui.action("salesOrder.confirm").tap();
    await this.ui.dialog("salesOrder.confirm").submit();
  }

  /** Starts a shipment of everything outstanding. It stays a draft until posted. */
  async ship() {
    await this.app.goto(this.page);
    await this.ui.action("salesOrder.ship").tap({ waitForSubmission: true });
    const id = await this.ui.recordId("shipment");
    return bindRecord(Shipment, { id }, this.context);
  }

  /** Moves its service lines, but `leaving`, to a new draft contract,
   *  and opens it. */
  async createContract({ leaving }: { leaving: string }) {
    const { ui } = this;
    await this.app.goto(this.page);
    // The menu is named for the record: "Actions for SO000004".
    await ui.press(`Actions for ${await ui.title()}`);
    await ui.press("Create Contract");
    await ui.press(`Select ${leaving}`);
    await ui.press("Create Contract", { saves: true });
    const id = await ui.recordId("contract");
    return bindRecord(Contract, { id, entered: {} }, this.context);
  }

  /** Drafts an invoice of what it has not invoiced, and opens it. */
  async invoice() {
    await this.app.goto(this.page);
    await this.ui.press("Invoice");
    const id = await this.ui.recordId("sales-invoice");
    return bindRecord(SalesInvoice, { id }, this.context);
  }

  /** What its pages must show. */
  readonly assert = {
    /** The order's page shows what was `entered`. */
    matchesEntered: async () => {
      await this.app.goto(this.page);
      const { entered } = this.made;
      await this.ui
        .properties()
        .sees(
          entered.customerId,
          entered.customerReference,
          entered.customerContactId,
          entered.customerEngineeringContactId,
          entered.requestedDate,
          entered.promisedDate,
          entered.salesPersonId
        );
      await this.ui.shows({
        shipToCustomerLocationId: entered.customerLocationId
      });
    },

    /** The line's form shows what was `entered` on it. */
    hasLine: async (line: {
      part: { readableId: string };
      entered: LineInput;
    }) => {
      await this.app.goto(this.page);
      await this.ui.named(line.part.readableId).click();
      // An existing line's dates are set beside its form, each on its own.
      const { requestedDate, promisedDate, ...entered } = line.entered;
      await this.ui.form("salesOrder.line").shows(entered);
      await this.ui.shows({ requestedDate, promisedDate });
    },

    /** The line's form warns that its promised date cannot be met. */
    cannotMeetDate: async (part: { readableId: string }, reason: RegExp) => {
      await this.app.goto(this.page);
      await this.ui.named(part.readableId).click();
      await this.ui.sees("This date cannot be met", reason);
    },

    /** The line's form offers no earlier date: its promise can be met. */
    canMeetDate: async (part: { readableId: string }) => {
      await this.app.goto(this.page);
      await this.ui.named(part.readableId).click();
      await this.ui.form("salesOrder.line").idle();
      await expect(this.ui.named(/^Use /)).toHaveCount(0);
    },

    /** The explorer marks the line's promise as one the lead time
     *  misses: kept by a user, or not confirmed (from a quote). */
    hasMissedDate: async (
      part: { readableId: string },
      mark: "Date kept" | "Date not confirmed"
    ) => {
      await this.app.goto(this.page);
      await expect(
        this.ui.named(new RegExp(`${part.readableId}\\b.*${mark}`))
      ).toBeVisible();
    },

    /** The line is promised for `date`. */
    isPromised: async (part: { readableId: string }, date: string) => {
      await this.app.goto(this.page);
      await this.ui.named(part.readableId).click();
      await this.ui.shows({ promisedDate: date });
    },

    hasStatus: async (status: string) => {
      await this.app.goto(this.page);
      await this.ui.status().sees(status);
    }
  };
}

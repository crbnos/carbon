// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  any,
  bindRecord,
  defineRecord,
  expect,
  form,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import { formatDate } from "@carbon/utils/date";
import type {
  salesOrderLineValidator,
  salesOrderValidator
} from "~/modules/sales/sales.models";
import { shipment } from "../inventory/shipment.ts";
import { salesInvoice } from "../invoicing/sales-invoice.ts";
import { laterDate } from "../made-up.ts";
import { contract } from "./contract.ts";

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

export const salesOrder = defineRecord({
  name: "salesOrder",

  async create({ app, ui }, { customer }: { customer: Customer }) {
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
  },

  actions: (order, context) => {
    const { app, ui } = context;
    const page = `/x/sales-order/${order.id}/details`;
    return {
      async addLine({ part, ...line }: SalesOrderLineInput) {
        await app.goto(page);
        // Opens the line form in a drawer; nothing is sent yet.
        await ui.action("salesOrder.addLine").tap();
        const entered = await ui.save(newLine, {
          itemId: part.readableId,
          requestedDate: laterDate(),
          promisedDate: laterDate(),
          ...line
        });
        return { part, entered };
      },

      /** Takes the earliest date its line can be promised for, as offered. */
      async promiseEarliest(part: { readableId: string }, earliest: string) {
        await app.goto(page);
        await ui.named(part.readableId).click();
        await ui.press(`Use ${formatDate(earliest)}`);
        await ui.form("salesOrder.line").submit();
      },

      /** Agrees the order with the customer: it can then be shipped. */
      async confirm() {
        await app.goto(page);
        await ui.action("salesOrder.confirm").tap();
        await ui.dialog("salesOrder.confirm").submit();
      },

      /** Starts a shipment of everything outstanding. It stays a draft until posted. */
      async ship() {
        await app.goto(page);
        await ui.action("salesOrder.ship").tap({ waitForSubmission: true });
        const id = await ui.recordId("shipment");
        return bindRecord(shipment, { id }, context);
      },

      /** Moves its service lines, but `leaving`, to a new draft contract,
       *  and opens it. */
      async createContract({ leaving }: { leaving: string }) {
        await app.goto(page);
        // The menu is named for the record: "Actions for SO000004".
        await ui.press(`Actions for ${await ui.title()}`);
        await ui.press("Create Contract");
        await ui.press(`Select ${leaving}`);
        await ui.press("Create Contract", { saves: true });
        const id = await ui.recordId("contract");
        return bindRecord(contract, { id, entered: {} }, context);
      },

      /** Drafts an invoice of what it has not invoiced, and opens it. */
      async invoice() {
        await app.goto(page);
        await ui.press("Invoice");
        const id = await ui.recordId("sales-invoice");
        return bindRecord(salesInvoice, { id }, context);
      },

      /** What its pages must show. */
      assert: {
        /** The order's page shows what was `entered`. */
        async matchesEntered() {
          await app.goto(page);
          const { entered } = order;
          await ui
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
          await ui.shows({
            shipToCustomerLocationId: entered.customerLocationId
          });
        },

        /** The line's form shows what was `entered` on it. */
        async hasLine(line: {
          part: { readableId: string };
          entered: LineInput;
        }) {
          await app.goto(page);
          await ui.named(line.part.readableId).click();
          // An existing line's dates are set beside its form, each on its own.
          const { requestedDate, promisedDate, ...entered } = line.entered;
          await ui.form("salesOrder.line").shows(entered);
          await ui.shows({ requestedDate, promisedDate });
        },

        /** The line's form warns that its promised date cannot be met. */
        async cannotMeetDate(part: { readableId: string }, reason: RegExp) {
          await app.goto(page);
          await ui.named(part.readableId).click();
          await ui.sees("This date cannot be met", reason);
        },

        /** The line's form offers no earlier date: its promise can be met. */
        async canMeetDate(part: { readableId: string }) {
          await app.goto(page);
          await ui.named(part.readableId).click();
          await ui.form("salesOrder.line").idle();
          await expect(ui.named(/^Use /)).toHaveCount(0);
        },

        /** The explorer marks the line's promise as one the lead time
         *  misses: kept by a user, or not confirmed (from a quote). */
        async hasMissedDate(
          part: { readableId: string },
          mark: "Date kept" | "Date not confirmed"
        ) {
          await app.goto(page);
          await expect(
            ui.named(new RegExp(`${part.readableId}\\b.*${mark}`))
          ).toBeVisible();
        },

        /** The line is promised for `date`. */
        async isPromised(part: { readableId: string }, date: string) {
          await app.goto(page);
          await ui.named(part.readableId).click();
          await ui.shows({ promisedDate: date });
        },

        async hasStatus(status: string) {
          await app.goto(page);
          await ui.status().sees(status);
        }
      }
    };
  }
});

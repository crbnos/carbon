// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  any,
  bindRecord,
  defineRecord,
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
import { laterDate } from "../made-up.ts";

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
    await app.open("/x/sales-order/new");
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
        await app.open(page);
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
        await app.open(page);
        await ui.named(part.readableId).tap();
        await ui.press(`Use ${formatDate(earliest)}`);
        await ui.form("salesOrder.line").submit();
      },

      /** Agrees the order with the customer: it can then be shipped. */
      async confirm() {
        await app.open(page);
        await ui.action("salesOrder.confirm").tap();
        await ui.dialog("salesOrder.confirm").submit();
      },

      /** Starts a shipment of everything outstanding. It stays a draft until posted. */
      async ship() {
        await app.open(page);
        await ui.action("salesOrder.ship").tap({ waitForSubmission: true });
        const id = await ui.recordId("shipment");
        return bindRecord(shipment, { id }, context);
      },

      /** What its pages must show. */
      assert: {
        /** The order's page shows what was `entered`. */
        async matchesEntered() {
          await app.open(page);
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
          await app.open(page);
          await ui.named(line.part.readableId).tap();
          // An existing line's dates are set beside its form, each on its own.
          const { requestedDate, promisedDate, ...entered } = line.entered;
          await ui.form("salesOrder.line").shows(entered);
          await ui.shows({ requestedDate, promisedDate });
        },

        /** The line's form warns that its promised date cannot be met. */
        async cannotMeetDate(part: { readableId: string }, reason: RegExp) {
          await app.open(page);
          await ui.named(part.readableId).tap();
          await ui.sees("This date cannot be met", reason);
        },

        /** The line is promised for `date`. */
        async isPromised(part: { readableId: string }, date: string) {
          await app.open(page);
          await ui.named(part.readableId).tap();
          await ui.shows({ promisedDate: date });
        },

        async hasStatus(status: string) {
          await app.open(page);
          await ui.status().sees(status);
        }
      }
    };
  }
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  any,
  bindRecord,
  defineRecord,
  faker,
  form,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type {
  quoteLineValidator,
  quoteValidator
} from "~/modules/sales/sales.models";
import { laterDate } from "../made-up.ts";
import { type Price, priceOne } from "../pricing.ts";
import { type Customer, salesOrder } from "./sales-order.ts";

const newQuote = form<TestFormInput<typeof quoteValidator>>("quote");
const newLine = form<TestFormInput<typeof quoteLineValidator>>("quote.line");

export const quote = defineRecord({
  name: "quote",

  async create({ app, ui }, { customer }: { customer: Customer }) {
    await app.open("/x/quote/new");
    const entered = await ui.save(newQuote, {
      customerId: customer.name,
      customerReference: unique("RFQ").replace(" ", "-"),
      customerContactId: customer.contact,
      customerEngineeringContactId: customer.contact,
      customerLocationId: customer.location,
      salesPersonId: any,
      estimatorId: any,
      dueDate: laterDate(),
      expirationDate: laterDate()
    });
    return { id: await ui.recordId("quote"), entered };
  },

  actions: (quote, context) => {
    const { app, ui } = context;
    const page = `/x/quote/${quote.id}/details`;
    return {
      /** A line of one `part`, at the price quoted for one. */
      async addLine({
        part,
        ...price
      }: Price & { part: { readableId: string } }) {
        await app.open(page);
        await ui.press("Add Line Item");
        await ui.save(newLine, {
          itemId: part.readableId,
          description: faker.commerce.productDescription()
        });
        await priceOne(ui, price);
      },

      /** Sends it to the customer. */
      async finalize() {
        await app.open(page);
        await ui.press("Finalize");
        await ui.press("Finalize", { saves: true });
      },

      /** The customer ordered it, one of each line. */
      async win({ poNumber }: { poNumber: string }) {
        await app.open(page);
        await ui.press("Won");
        await ui.type("Purchase Order Number", poNumber);
        await ui.press("Next");
        await ui.press("1");
        await ui.press("Next");
        await ui.press("Convert", { saves: true });
        const id = await ui.recordId("sales-order");
        const { customerId, customerContactId, salesPersonId } = quote.entered;
        return bindRecord(
          salesOrder,
          {
            id,
            entered: {
              customerId,
              customerContactId,
              salesPersonId,
              customerReference: poNumber
            }
          },
          context
        );
      },

      /** What its pages must show. */
      assert: {
        async matchesEntered() {
          await app.open(page);
          const { entered } = quote;
          await ui
            .properties()
            .sees(
              entered.customerId,
              entered.customerReference,
              entered.customerContactId,
              entered.customerEngineeringContactId,
              entered.salesPersonId,
              entered.estimatorId,
              entered.dueDate,
              entered.expirationDate
            );
        },
        async hasStatus(status: string) {
          await app.open(page);
          await ui.status().sees(status);
        }
      }
    };
  }
});

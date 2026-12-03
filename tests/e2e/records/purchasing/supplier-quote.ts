// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  bindRecord,
  defineRecord,
  faker,
  form,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type {
  supplierQuoteLineValidator,
  supplierQuoteValidator
} from "~/modules/purchasing/purchasing.models";
import { laterDate } from "../made-up.ts";
import { type Price, priceOne } from "../pricing.ts";
import { purchaseOrder, type Supplier } from "./purchase-order.ts";

const newQuote =
  form<TestFormInput<typeof supplierQuoteValidator>>("supplierQuote");
const newLine =
  form<TestFormInput<typeof supplierQuoteLineValidator>>("supplierQuote.line");

export const supplierQuote = defineRecord({
  name: "supplierQuote",

  async create({ app, ui }, { supplier }: { supplier: Supplier }) {
    await app.open("/x/supplier-quote/new");
    const entered = await ui.save(newQuote, {
      supplierId: supplier.name,
      supplierReference: unique("SQ").replace(" ", "-"),
      supplierLocationId: supplier.location,
      supplierContactId: supplier.contact,
      expirationDate: laterDate()
    });
    return { id: await ui.recordId("supplier-quote"), entered };
  },

  actions: (quote, context) => {
    const { app, ui } = context;
    const page = `/x/supplier-quote/${quote.id}/details`;
    return {
      /** A line of one `part`, at the price the supplier asks for one. */
      async addLine({
        part,
        ...price
      }: Price & { part: { readableId: string } }) {
        await app.open(page);
        await ui.press("Add Line Item");
        await ui.save(newLine, {
          itemId: part.readableId,
          description: faker.commerce.productDescription(),
          supplierPartId: unique("SP").replace(" ", "-")
        });
        await priceOne(ui, price);
      },

      /** It can then be ordered. */
      async finalize() {
        await app.open(page);
        await ui.press("Finalize");
        await ui.press("Finalize", { saves: true });
      },

      /** Orders one of each line from the supplier. */
      async order() {
        await app.open(page);
        await ui.press("Order");
        await ui.press("1");
        await ui.press("Convert", { saves: true });
        const id = await ui.recordId("purchase-order");
        const { supplierId, supplierReference } = quote.entered;
        return bindRecord(
          purchaseOrder,
          { id, entered: { supplierId, supplierReference } },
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
              entered.supplierId,
              entered.supplierReference,
              entered.supplierLocationId,
              entered.supplierContactId,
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

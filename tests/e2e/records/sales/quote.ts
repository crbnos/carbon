// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  any,
  bindRecord,
  faker,
  form,
  type Made,
  type RecordContext,
  TestRecord,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type {
  quoteLineValidator,
  quoteMaterialValidator,
  quoteValidator
} from "~/modules/sales/sales.models";
import { laterDate } from "../made-up.ts";
import { type Price, priceOne } from "../pricing.ts";
import { type Customer, SalesOrder } from "./sales-order.ts";

const newQuote = form<TestFormInput<typeof quoteValidator>>("quote");
const newLine = form<TestFormInput<typeof quoteLineValidator>>("quote.line");
export const quoteMaterial =
  form<TestFormInput<typeof quoteMaterialValidator>>("quote.material");
export type QuoteMaterialInput = TestFormInput<typeof quoteMaterialValidator>;

async function create(
  { app, ui }: RecordContext,
  { customer }: { customer: Customer }
) {
  await app.goto("/x/quote/new");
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
}

export class Quote extends TestRecord<Made<typeof create>> {
  static readonly recordName = "quote";
  static readonly create = create;

  private get page() {
    return `/x/quote/${this.made.id}/details`;
  }

  /** A line of one `part`, at the price quoted for one. */
  async addLine({ part, ...price }: Price & { part: { readableId: string } }) {
    await this.app.goto(this.page);
    await this.ui.press("Add Line Item");
    await this.ui.save(newLine, {
      itemId: part.readableId,
      description: faker.commerce.productDescription()
    });
    await priceOne(this.ui, price);
  }

  /** A line of one made `assembly`, with `material` on its bill of
   *  materials, filled with `input`. Returns the line's page. */
  async addMaterial({
    assembly,
    material,
    ...input
  }: Omit<QuoteMaterialInput, "itemId"> & {
    assembly: { readableId: string };
    material: { readableId: string };
  }) {
    const { ui } = this;
    await this.app.goto(this.page);
    await ui.press("Add Line Item");
    await ui.save(newLine, {
      itemId: assembly.readableId,
      description: faker.commerce.productDescription()
    });
    // The new line opens; the explorer links it by its part ID.
    const href = await ui
      .named(assembly.readableId)
      .first()
      .getAttribute("href");
    if (!href?.match(/^\/x\/quote\/[^/]+\/[^/]+\/details$/)) {
      throw new Error(`no line of ${assembly.readableId} is linked: ${href}`);
    }
    // A new material opens with its form.
    await ui.press("Add Item");
    await ui.save(quoteMaterial, { itemId: material.readableId, ...input });
    return href;
  }

  /** Opens the line's only material, with its form. */
  async openMaterial(line: string) {
    await this.app.goto(line);
    await this.ui.press("Edit");
  }

  /** Sends it to the customer. */
  async finalize() {
    await this.app.goto(this.page);
    await this.ui.press("Finalize");
    await this.ui.press("Finalize", { saves: true });
  }

  /** The customer ordered it, one of each line. */
  async win({ poNumber }: { poNumber: string }) {
    const { ui } = this;
    await this.app.goto(this.page);
    await ui.press("Won");
    await ui.type("Purchase Order Number", poNumber);
    await ui.press("Next");
    await ui.press("1");
    await ui.press("Next");
    await ui.press("Convert", { saves: true });
    const id = await ui.recordId("sales-order");
    const { customerId, customerContactId, salesPersonId } = this.made.entered;
    return bindRecord(
      SalesOrder,
      {
        id,
        entered: {
          customerId,
          customerContactId,
          salesPersonId,
          customerReference: poNumber
        }
      },
      this.context
    );
  }

  readonly assert = {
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
          entered.salesPersonId,
          entered.estimatorId,
          entered.dueDate,
          entered.expirationDate
        );
    },
    hasStatus: async (status: string) => {
      await this.app.goto(this.page);
      await this.ui.status().sees(status);
    }
  };
}

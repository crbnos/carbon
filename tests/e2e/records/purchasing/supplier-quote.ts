// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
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
  supplierQuoteLineValidator,
  supplierQuoteValidator
} from "~/modules/purchasing/purchasing.models";
import { laterDate } from "../made-up.ts";
import { type Price, priceOne } from "../pricing.ts";
import { PurchaseOrder, type Supplier } from "./purchase-order.ts";

const newQuote =
  form<TestFormInput<typeof supplierQuoteValidator>>("supplierQuote");
const newLine =
  form<TestFormInput<typeof supplierQuoteLineValidator>>("supplierQuote.line");

async function create(
  { app, ui }: RecordContext,
  { supplier }: { supplier: Supplier }
) {
  await app.goto("/x/supplier-quote/new");
  const entered = await ui.save(newQuote, {
    supplierId: supplier.name,
    supplierReference: unique("SQ").replace(" ", "-"),
    supplierLocationId: supplier.location,
    supplierContactId: supplier.contact,
    expirationDate: laterDate()
  });
  return { id: await ui.recordId("supplier-quote"), entered };
}

export class SupplierQuote extends TestRecord<Made<typeof create>> {
  static readonly recordName = "supplierQuote";
  static readonly create = create;

  private get page() {
    return `/x/supplier-quote/${this.made.id}/details`;
  }

  /** A line of one `part`, at the price the supplier asks for one. */
  async addLine({ part, ...price }: Price & { part: { readableId: string } }) {
    await this.app.goto(this.page);
    await this.ui.press("Add Line Item");
    await this.ui.save(newLine, {
      itemId: part.readableId,
      description: faker.commerce.productDescription(),
      supplierPartId: unique("SP").replace(" ", "-")
    });
    await priceOne(this.ui, price);
  }

  /** It can then be ordered. */
  async finalize() {
    await this.app.goto(this.page);
    await this.ui.press("Finalize");
    await this.ui.press("Finalize", { saves: true });
  }

  /** Orders one of each line from the supplier. */
  async order() {
    const { ui } = this;
    await this.app.goto(this.page);
    await ui.press("Order");
    await ui.press("1");
    await ui.press("Convert", { saves: true });
    const id = await ui.recordId("purchase-order");
    const { supplierId, supplierReference } = this.made.entered;
    return bindRecord(
      PurchaseOrder,
      { id, entered: { supplierId, supplierReference } },
      this.context
    );
  }

  /** What its pages must show. */
  readonly assert = {
    matchesEntered: async () => {
      await this.app.goto(this.page);
      const { entered } = this.made;
      await this.ui
        .properties()
        .sees(
          entered.supplierId,
          entered.supplierReference,
          entered.supplierLocationId,
          entered.supplierContactId,
          entered.expirationDate
        );
    },
    hasStatus: async (status: string) => {
      await this.app.goto(this.page);
      await this.ui.status().sees(status);
    }
  };
}

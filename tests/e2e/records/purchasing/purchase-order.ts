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
  purchaseOrderLineValidator,
  purchaseOrderValidator
} from "~/modules/purchasing/purchasing.models";
import { Receipt } from "../inventory/receipt.ts";
import { PurchaseInvoice } from "../invoicing/purchase-invoice.ts";
import { laterDate } from "../made-up.ts";

type LineInput = TestFormInput<typeof purchaseOrderLineValidator>;

const newOrder =
  form<TestFormInput<typeof purchaseOrderValidator>>("purchaseOrder");
const newLine = form<LineInput>("purchaseOrder.line");

/** A supplier, with what the pickers list of its location and contact. */
export interface Supplier {
  name: string;
  location: string;
  contact: string;
}

/** A line of `part`, which the item picker lists by its part ID. */
export type PurchaseOrderLineInput = Omit<LineInput, "itemId"> & {
  part: { readableId: string };
};

async function create(
  { app, ui }: RecordContext,
  { supplier }: { supplier: Supplier }
) {
  await app.goto("/x/purchase-order/new");
  const entered = await ui.save(newOrder, {
    supplierId: supplier.name,
    supplierReference: unique("Q").replace(" ", "-"),
    supplierLocationId: supplier.location,
    supplierContactId: supplier.contact
  });
  return { id: await ui.recordId("purchase-order"), entered };
}

export class PurchaseOrder extends TestRecord<Made<typeof create>> {
  static readonly recordName = "purchaseOrder";
  static readonly create = create;

  private get page() {
    return `/x/purchase-order/${this.made.id}/details`;
  }

  async addLine({ part, ...line }: PurchaseOrderLineInput) {
    await this.app.goto(this.page);
    // Opens the line form in a drawer; nothing is sent yet.
    await this.ui.action("purchaseOrder.addLine").tap();
    const entered = await this.ui.save(newLine, {
      itemId: part.readableId,
      description: faker.commerce.productDescription(),
      requiredDate: laterDate(),
      promisedDate: laterDate(),
      ...line
    });
    return { part, entered };
  }

  /** Sends the order to the supplier: it can then be received. */
  async finalize() {
    await this.app.goto(this.page);
    await this.ui.action("purchaseOrder.finalize").tap();
    await this.ui.dialog("purchaseOrder.finalize").submit();
  }

  /** Starts a receipt for everything outstanding. It stays a draft until posted. */
  async receive() {
    await this.app.goto(this.page);
    await this.ui
      .action("purchaseOrder.receive")
      .tap({ waitForSubmission: true });
    const id = await this.ui.recordId("receipt");
    return bindRecord(Receipt, { id }, this.context);
  }

  /** Makes a draft invoice of what was received. */
  async invoice() {
    await this.app.goto(this.page);
    await this.ui.action("purchaseOrder.invoice").tap({ waitForPage: true });
    const id = await this.ui.recordId("purchase-invoice");
    return bindRecord(PurchaseInvoice, { id }, this.context);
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
          entered.supplierId,
          entered.supplierReference,
          entered.supplierLocationId,
          entered.supplierContactId
        );
    },

    /** The line's form shows what was `entered` on it. */
    hasLine: async (line: {
      part: { readableId: string };
      entered: LineInput;
    }) => {
      await this.app.goto(this.page);
      await this.ui.named(line.part.readableId).click();
      // An existing line's dates are set beside its form, each on its own.
      const { requiredDate, promisedDate, ...entered } = line.entered;
      await this.ui.form("purchaseOrder.line").shows(entered);
      await this.ui.shows({ requiredDate, promisedDate });
    },

    hasStatus: async (status: string) => {
      await this.app.goto(this.page);
      await this.ui.status().sees(status);
    }
  };
}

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
  purchaseOrderLineValidator,
  purchaseOrderValidator
} from "~/modules/purchasing/purchasing.models";
import { receipt } from "../inventory/receipt.ts";
import { purchaseInvoice } from "../invoicing/purchase-invoice.ts";
import { laterDate } from "../made-up.ts";

type LineInput = TestFormInput<typeof purchaseOrderLineValidator>;

const newOrder =
  form<TestFormInput<typeof purchaseOrderValidator>>("purchaseOrder");
const newLine = form<LineInput>("purchaseOrder.line");

/** A supplier, with what the pickers list of its location and contact. */
interface Supplier {
  name: string;
  location: string;
  contact: string;
}

/** A line of `part`, which the item picker lists by its part ID. */
export type PurchaseOrderLineInput = Omit<LineInput, "itemId"> & {
  part: { readableId: string };
};

export const purchaseOrder = defineRecord({
  name: "purchaseOrder",

  async create({ app, ui }, { supplier }: { supplier: Supplier }) {
    await app.open("/x/purchase-order/new");
    const entered = await ui.save(newOrder, {
      supplierId: supplier.name,
      supplierReference: unique("Q").replace(" ", "-"),
      supplierLocationId: supplier.location,
      supplierContactId: supplier.contact
    });
    return { id: await ui.recordId("purchase-order"), entered };
  },

  actions: (order, context) => {
    const { app, ui } = context;
    const page = `/x/purchase-order/${order.id}/details`;
    return {
      async addLine({ part, ...line }: PurchaseOrderLineInput) {
        await app.open(page);
        // Opens the line form in a drawer; nothing is sent yet.
        await ui.action("purchaseOrder.addLine").tap();
        const entered = await ui.save(newLine, {
          itemId: part.readableId,
          description: faker.commerce.productDescription(),
          requiredDate: laterDate(),
          promisedDate: laterDate(),
          ...line
        });
        return { part, entered };
      },

      /** Sends the order to the supplier: it can then be received. */
      async finalize() {
        await app.open(page);
        await ui.action("purchaseOrder.finalize").tap();
        await ui.dialog("purchaseOrder.finalize").submit();
      },

      /** Starts a receipt for everything outstanding. It stays a draft until posted. */
      async receive() {
        await app.open(page);
        await ui
          .action("purchaseOrder.receive")
          .tap({ waitForSubmission: true });
        const id = await ui.recordId("receipt");
        return bindRecord(receipt, { id }, context);
      },

      /** Makes a draft invoice of what was received. */
      async invoice() {
        await app.open(page);
        await ui
          .action("purchaseOrder.invoice")
          .tap({ waitForSubmission: true });
        const id = await ui.recordId("purchase-invoice");
        return bindRecord(purchaseInvoice, { id }, context);
      },

      /** What its pages must show. */
      assert: {
        /** The order's page shows what was `entered`. */
        async matchesEntered() {
          await app.open(page);
          const { entered } = order;
          await ui
            .text("record.properties")
            .shows(
              entered.supplierId,
              entered.supplierReference,
              entered.supplierLocationId,
              entered.supplierContactId
            );
        },

        /** The line's form shows what was `entered` on it. */
        async hasLine(line: {
          part: { readableId: string };
          entered: LineInput;
        }) {
          await app.open(page);
          await ui.named(line.part.readableId).tap();
          // An existing line's dates are set beside its form, each on its own.
          const { requiredDate, promisedDate, ...entered } = line.entered;
          await ui.form("purchaseOrder.line").shows(entered);
          await ui.shows({ requiredDate, promisedDate });
        },

        async hasStatus(status: string) {
          await app.open(page);
          await ui.text("record.status").shows(status);
        }
      }
    };
  }
});

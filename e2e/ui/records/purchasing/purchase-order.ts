// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  defineRecord,
  form,
  row,
  rows,
  type TestFormInput
} from "@carbon/testing/helpers";
import type {
  purchaseOrderLineValidator,
  purchaseOrderValidator
} from "~/modules/purchasing/purchasing.models";

type LineInput = TestFormInput<typeof purchaseOrderLineValidator>;

const newOrder =
  form<TestFormInput<typeof purchaseOrderValidator>>("purchaseOrder");
const newLine = form<LineInput>("purchaseOrder.line");

/** A line of `part`, which the item picker lists by its part ID. */
export type PurchaseOrderLineInput = Omit<LineInput, "itemId"> & {
  part: { readableId: string };
};

export const purchaseOrder = defineRecord({
  name: "purchaseOrder",

  async create(
    { app, ui, db, company },
    input: { supplier: { id: string; name: string } }
  ) {
    await app.open("/x/purchase-order/new");
    await ui.save(newOrder, { supplierId: input.supplier.name });
    // The test's supplier is new, so this is its only order.
    const order = await row(
      db
        .from("purchaseOrder")
        .select("id")
        .eq("supplierId", input.supplier.id)
        .eq("companyId", company.id)
    );
    return { id: order.id, supplierId: input.supplier.id };
  },

  actions: (order, { app, ui, db, company }) => ({
    async addLine({ part, ...line }: PurchaseOrderLineInput) {
      await app.open(`/x/purchase-order/${order.id}/details`);
      // Opens the line form in a drawer; nothing is sent yet.
      await ui.action("purchaseOrder.addLine").tap();
      await ui.save(newLine, { itemId: part.readableId, ...line });
    },

    /** Sends the order to the supplier: it can then be received. */
    async finalize() {
      await app.open(`/x/purchase-order/${order.id}/details`);
      await ui.action("purchaseOrder.finalize").tap();
      await ui.dialog("purchaseOrder.finalize").submit();
    },

    /** Starts a receipt for everything outstanding. It stays a draft until posted. */
    async receive() {
      await app.open(`/x/purchase-order/${order.id}/details`);
      await ui.action("purchaseOrder.receive").tap({ waitForSubmission: true });
      const receipt = await row(
        db
          .from("receipt")
          .select("id")
          .eq("sourceDocumentId", order.id)
          .eq("companyId", company.id)
      );
      return { id: receipt.id };
    },

    /** Makes a draft invoice of what was received. */
    async invoice() {
      await app.open(`/x/purchase-order/${order.id}/details`);
      await ui.action("purchaseOrder.invoice").tap({ waitForSubmission: true });
      const line = await row(
        db
          .from("purchaseInvoiceLine")
          .select("invoiceId")
          .eq("purchaseOrderId", order.id)
          .eq("companyId", company.id)
      );
      return { id: line.invoiceId, supplierId: order.supplierId };
    }
  }),

  questions: (order, { db, company }) => ({
    async status() {
      const found = await row(
        db
          .from("purchaseOrder")
          .select("status")
          .eq("id", order.id)
          .eq("companyId", company.id)
      );
      return found.status;
    },
    /** Each line's ordered quantity, price and received quantity. */
    lines: () =>
      rows(
        db
          .from("purchaseOrderLine")
          .select("purchaseQuantity, supplierUnitPrice, quantityReceived")
          .eq("purchaseOrderId", order.id)
          .eq("companyId", company.id)
      )
  })
});

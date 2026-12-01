// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getRegistryId } from "@carbon/testing";
import {
  defineRecord,
  type FormValues,
  row,
  rows
} from "@carbon/testing/helpers";
import type {
  purchaseOrderLineValidator,
  purchaseOrderValidator
} from "~/modules/purchasing/purchasing.models";

type Line = FormValues<typeof purchaseOrderLineValidator>;

export interface PurchaseOrderLineInput extends Pick<
  Line,
  "purchaseQuantity" | "supplierUnitPrice"
> {
  /** The part ID as the item picker lists it. */
  part: { readableId: string };
}

export const purchaseOrder = defineRecord({
  name: "purchaseOrder",

  async create(
    { app, ui, db, company },
    input: { supplier: { id: string; name: string } }
  ) {
    await app.open("/x/purchase-order/new");
    await ui.fill<typeof purchaseOrderValidator>({
      supplierId: input.supplier.name
    });
    await ui.submit();
    // The test's supplier is new, so this is its only order.
    const order = await row(
      db
        .from("purchaseOrder")
        .select("id")
        .eq("supplierId", input.supplier.id)
        .eq("companyId", company.id)
    );
    return { id: order.id };
  },

  actions: (order, { app, ui, db, company }) => ({
    async addLine({ part, ...line }: PurchaseOrderLineInput) {
      await app.open(`/x/purchase-order/${order.id}/details`);
      // Opens the line form in a drawer; nothing is sent yet.
      await ui.action(getRegistryId("purchaseOrder.addLine")).tap();
      const form = ui.form(getRegistryId("purchaseOrder.lineForm"));
      await form.fill<typeof purchaseOrderLineValidator>({
        itemId: part.readableId,
        ...line
      });
      await form.submit();
    },

    /** Sends the order to the supplier: it can then be received. */
    async finalize() {
      await app.open(`/x/purchase-order/${order.id}/details`);
      await ui.action(getRegistryId("purchaseOrder.finalize")).tap();
      await ui.dialog(getRegistryId("purchaseOrder.finalizeDialog")).submit();
    },

    /** Starts a receipt for everything outstanding. It stays a draft until posted. */
    async receive() {
      await app.open(`/x/purchase-order/${order.id}/details`);
      await ui
        .action(getRegistryId("purchaseOrder.receive"))
        .tap({ waitForSubmission: true });
      const receipt = await row(
        db
          .from("receipt")
          .select("id")
          .eq("sourceDocumentId", order.id)
          .eq("companyId", company.id)
      );
      return { id: receipt.id };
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

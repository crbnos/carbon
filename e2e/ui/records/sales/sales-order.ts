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
  salesOrderLineValidator,
  salesOrderValidator
} from "~/modules/sales/sales.models";
import { acknowledgeRules } from "../rule-violation.ts";

type LineInput = TestFormInput<typeof salesOrderLineValidator>;

const newOrder = form<TestFormInput<typeof salesOrderValidator>>("salesOrder");
const newLine = form<LineInput>("salesOrder.line");

/** A line of `part`, which the item picker lists by its part ID. */
export type SalesOrderLineInput = Omit<LineInput, "itemId"> & {
  part: { readableId: string };
};

export const salesOrder = defineRecord({
  name: "salesOrder",

  async create(
    { app, ui, db, company },
    input: {
      customer: { id: string; name: string };
      location?: { name: string };
    }
  ) {
    await app.open("/x/sales-order/new");
    await ui.save(newOrder, {
      customerId: input.customer.name,
      customerLocationId: input.location?.name
    });
    // The test's customer is new, so this is its only order.
    const order = await row(
      db
        .from("salesOrder")
        .select("id")
        .eq("customerId", input.customer.id)
        .eq("companyId", company.id)
    );
    return { id: order.id };
  },

  actions: (order, { app, ui, db, company }) => {
    const status = async () =>
      (
        await row(
          db
            .from("salesOrder")
            .select("status")
            .eq("id", order.id)
            .eq("companyId", company.id)
        )
      ).status;
    const lineCount = async () =>
      (
        await rows(
          db
            .from("salesOrderLine")
            .select("id")
            .eq("salesOrderId", order.id)
            .eq("companyId", company.id)
        )
      ).length;
    return {
      async addLine(
        { part, ...line }: SalesOrderLineInput,
        options: { acknowledgeWarnings?: boolean } = {}
      ) {
        await app.open(`/x/sales-order/${order.id}/details`);
        const before = await lineCount();
        // Opens the line form in a drawer; nothing is sent yet.
        await ui.action("salesOrder.addLine").tap();
        await ui.save(newLine, { itemId: part.readableId, ...line });
        await acknowledgeRules(
          ui,
          async () => (await lineCount()) > before,
          options
        );
      },

      /** Agrees the order with the customer: it can then be shipped. */
      async confirm(options: { acknowledgeWarnings?: boolean } = {}) {
        await app.open(`/x/sales-order/${order.id}/details`);
        await ui.action("salesOrder.confirm").tap();
        await ui.dialog("salesOrder.confirm").submit();
        await acknowledgeRules(
          ui,
          async () => (await status()) !== "Draft",
          options
        );
      },

      /** Starts a shipment of everything outstanding. It stays a draft until posted. */
      async ship() {
        await app.open(`/x/sales-order/${order.id}/details`);
        await ui.action("salesOrder.ship").tap({ waitForSubmission: true });
        return row(
          db
            .from("shipment")
            .select("id")
            .eq("sourceDocumentId", order.id)
            .eq("companyId", company.id)
        );
      }
    };
  },

  questions: (order, { db, company }) => ({
    async status() {
      const found = await row(
        db
          .from("salesOrder")
          .select("status")
          .eq("id", order.id)
          .eq("companyId", company.id)
      );
      return found.status;
    },
    /** Each line's ordered quantity, price, and what was shipped and invoiced of it. */
    lines: () =>
      rows(
        db
          .from("salesOrderLine")
          .select("saleQuantity, unitPrice, quantitySent, quantityInvoiced")
          .eq("salesOrderId", order.id)
          .eq("companyId", company.id)
      )
  })
});

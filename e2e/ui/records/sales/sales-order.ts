// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  defineRecord,
  form,
  row,
  rows,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type {
  salesOrderLineValidator,
  salesOrderValidator
} from "~/modules/sales/sales.models";
import { laterDate, listedLocation, oneOf } from "../made-up.ts";
import { acknowledgeRules } from "../rule-violation.ts";

type LineInput = TestFormInput<typeof salesOrderLineValidator>;

const newOrder = form<TestFormInput<typeof salesOrderValidator>>("salesOrder");
const newLine = form<LineInput>("salesOrder.line");

/** A customer, with what the pickers list of its location and contact. */
interface Customer {
  id: string;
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

  async create({ app, ui, db, company }, { customer }: { customer: Customer }) {
    const entered = {
      customerId: customer.name,
      customerReference: unique("PO").replace(" ", "-"),
      customerContactId: customer.contact,
      customerEngineeringContactId: customer.contact,
      customerLocationId: customer.location,
      requestedDate: laterDate(),
      promisedDate: laterDate(),
      salesPersonId: await oneOf(
        db
          .from("employees")
          .select("name")
          .eq("active", true)
          .eq("companyId", company.id)
      )
    };
    await app.open("/x/sales-order/new");
    await ui.save(newOrder, entered);
    // The test's customer is new, so this is its only order.
    const order = await row(
      db
        .from("salesOrder")
        .select("id")
        .eq("customerId", customer.id)
        .eq("companyId", company.id)
    );
    return { id: order.id, entered };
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
        const entered = {
          requestedDate: laterDate(),
          promisedDate: laterDate(),
          ...line
        };
        await ui.save(newLine, { itemId: part.readableId, ...entered });
        await acknowledgeRules(
          ui,
          async () => (await lineCount()) > before,
          options
        );
        return { entered };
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
    /** What the order holds of what was `entered`. */
    async saved() {
      const header = await row(
        db
          .from("salesOrder")
          .select(
            "customerReference, customer!salesOrder_customerId_fkey(name), location:customerLocation(name, address!inner(addressLine1, addressLine2, city, stateProvince))"
          )
          .eq("id", order.id)
          .eq("companyId", company.id)
      );
      const people = await row(
        db
          .from("salesOrder")
          .select(
            "salesPersonId, contact:customerContact!salesOrder_customerContactId_fkey(contact(fullName)), engineer:customerContact!salesOrder_customerEngineeringContactId_fkey(contact(fullName))"
          )
          .eq("id", order.id)
          .eq("companyId", company.id)
      );
      const salesPerson = await row(
        db
          .from("user")
          .select("fullName")
          .eq("id", people.salesPersonId ?? "")
      );
      const dates = await row(
        db
          .from("salesOrderShipment")
          .select("receiptRequestedDate, receiptPromisedDate")
          .eq("id", order.id)
          .eq("companyId", company.id)
      );
      return {
        customerId: header.customer?.name,
        customerReference: header.customerReference,
        customerContactId: people.contact?.contact?.fullName,
        customerEngineeringContactId: people.engineer?.contact?.fullName,
        customerLocationId:
          header.location &&
          listedLocation(header.location.name, header.location.address),
        requestedDate: dates.receiptRequestedDate,
        promisedDate: dates.receiptPromisedDate,
        salesPersonId: salesPerson.fullName?.trim()
      };
    },
    /** What the order's one line holds of what was `entered`. */
    savedLine: () =>
      row(
        db
          .from("salesOrderLine")
          .select("requestedDate, promisedDate, saleQuantity, unitPrice")
          .eq("salesOrderId", order.id)
          .eq("companyId", company.id)
      ),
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

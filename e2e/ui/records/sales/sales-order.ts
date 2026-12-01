// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  defineRecord,
  form,
  type TestFormInput,
  unique
} from "@carbon/testing/helpers";
import type {
  salesOrderLineValidator,
  salesOrderValidator
} from "~/modules/sales/sales.models";
import { employee, laterDate, listedLocation } from "../made-up.ts";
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

  async create(context, { customer }: { customer: Customer }) {
    const { app, ui, db, company } = context;
    const entered = {
      customerId: customer.name,
      customerReference: unique("PO").replace(" ", "-"),
      customerContactId: customer.contact,
      customerEngineeringContactId: customer.contact,
      customerLocationId: customer.location,
      requestedDate: laterDate(),
      promisedDate: laterDate(),
      salesPersonId: await employee(context)
    };
    await app.open("/x/sales-order/new");
    await ui.save(newOrder, entered);
    // The test's customer is new, so this is its only order.
    const order = await db
      .selectFrom("salesOrder")
      .where("customerId", "=", customer.id)
      .where("companyId", "=", company.id)
      .select("id")
      .executeTakeFirstOrThrow();
    return { id: order.id, entered };
  },

  actions: (order, { app, ui, db, company }) => {
    const status = async () =>
      (
        await db
          .selectFrom("salesOrder")
          .where("id", "=", order.id)
          .where("companyId", "=", company.id)
          .select("status")
          .executeTakeFirstOrThrow()
      ).status;
    const lineCount = async () =>
      (
        await db
          .selectFrom("salesOrderLine")
          .where("salesOrderId", "=", order.id)
          .where("companyId", "=", company.id)
          .select("id")
          .execute()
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
        return db
          .selectFrom("shipment")
          .where("sourceDocumentId", "=", order.id)
          .where("companyId", "=", company.id)
          .select("id")
          .executeTakeFirstOrThrow();
      }
    };
  },

  questions: (order, { db, company }) => ({
    async status() {
      const found = await db
        .selectFrom("salesOrder")
        .where("id", "=", order.id)
        .where("companyId", "=", company.id)
        .select("status")
        .executeTakeFirstOrThrow();
      return found.status;
    },
    /** What the order holds of what was `entered`. */
    async saved() {
      const {
        name,
        addressLine1,
        addressLine2,
        city,
        stateProvince,
        ...found
      } = await db
        .selectFrom("salesOrder")
        .innerJoin("customer", "customer.id", "salesOrder.customerId")
        .innerJoin(
          "customerLocation as location",
          "location.id",
          "salesOrder.customerLocationId"
        )
        .innerJoin("address", "address.id", "location.addressId")
        .innerJoin(
          "customerContact as buys",
          "buys.id",
          "salesOrder.customerContactId"
        )
        .innerJoin("contact as buyer", "buyer.id", "buys.contactId")
        .innerJoin(
          "customerContact as designs",
          "designs.id",
          "salesOrder.customerEngineeringContactId"
        )
        .innerJoin("contact as engineer", "engineer.id", "designs.contactId")
        .innerJoin("user as seller", "seller.id", "salesOrder.salesPersonId")
        .innerJoin(
          "salesOrderShipment as shipment",
          "shipment.id",
          "salesOrder.id"
        )
        .where("salesOrder.id", "=", order.id)
        .where("salesOrder.companyId", "=", company.id)
        .select([
          "customer.name as customerId",
          "salesOrder.customerReference",
          "buyer.fullName as customerContactId",
          "engineer.fullName as customerEngineeringContactId",
          "shipment.receiptRequestedDate as requestedDate",
          "shipment.receiptPromisedDate as promisedDate",
          "seller.fullName as salesPersonId",
          "location.name",
          "address.addressLine1",
          "address.addressLine2",
          "address.city",
          "address.stateProvince"
        ])
        .executeTakeFirstOrThrow();
      const address = { addressLine1, addressLine2, city, stateProvince };
      return { ...found, customerLocationId: listedLocation(name, address) };
    },
    /** What the order's one line holds of what was `entered`. */
    savedLine: () =>
      db
        .selectFrom("salesOrderLine")
        .where("salesOrderId", "=", order.id)
        .where("companyId", "=", company.id)
        .select(["requestedDate", "promisedDate", "saleQuantity", "unitPrice"])
        .executeTakeFirstOrThrow(),
    /** Each line's ordered quantity, price, and what was shipped and invoiced of it. */
    lines: () =>
      db
        .selectFrom("salesOrderLine")
        .where("salesOrderId", "=", order.id)
        .where("companyId", "=", company.id)
        .select([
          "saleQuantity",
          "unitPrice",
          "quantitySent",
          "quantityInvoiced"
        ])
        .execute()
  })
});

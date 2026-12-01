// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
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
import { laterDate, listedLocation } from "../made-up.ts";

type LineInput = TestFormInput<typeof purchaseOrderLineValidator>;

const newOrder =
  form<TestFormInput<typeof purchaseOrderValidator>>("purchaseOrder");
const newLine = form<LineInput>("purchaseOrder.line");

/** A supplier, with what the pickers list of its location and contact. */
interface Supplier {
  id: string;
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

  async create({ app, ui, db, company }, { supplier }: { supplier: Supplier }) {
    const entered = {
      supplierId: supplier.name,
      supplierReference: unique("Q").replace(" ", "-"),
      supplierLocationId: supplier.location,
      supplierContactId: supplier.contact
    };
    await app.open("/x/purchase-order/new");
    await ui.save(newOrder, entered);
    // The test's supplier is new, so this is its only order.
    const order = await db
      .selectFrom("purchaseOrder")
      .where("supplierId", "=", supplier.id)
      .where("companyId", "=", company.id)
      .select("id")
      .executeTakeFirstOrThrow();
    return { id: order.id, supplierId: supplier.id, entered };
  },

  actions: (order, { app, ui, db, company }) => ({
    async addLine({ part, ...line }: PurchaseOrderLineInput) {
      await app.open(`/x/purchase-order/${order.id}/details`);
      // Opens the line form in a drawer; nothing is sent yet.
      await ui.action("purchaseOrder.addLine").tap();
      const entered = {
        description: faker.commerce.productDescription(),
        requiredDate: laterDate(),
        promisedDate: laterDate(),
        ...line
      };
      await ui.save(newLine, { itemId: part.readableId, ...entered });
      return { entered };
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
      const receipt = await db
        .selectFrom("receipt")
        .where("sourceDocumentId", "=", order.id)
        .where("companyId", "=", company.id)
        .select("id")
        .executeTakeFirstOrThrow();
      return { id: receipt.id };
    },

    /** Makes a draft invoice of what was received. */
    async invoice() {
      await app.open(`/x/purchase-order/${order.id}/details`);
      await ui.action("purchaseOrder.invoice").tap({ waitForSubmission: true });
      const line = await db
        .selectFrom("purchaseInvoiceLine")
        .where("purchaseOrderId", "=", order.id)
        .where("companyId", "=", company.id)
        .select("invoiceId")
        .executeTakeFirstOrThrow();
      return { id: line.invoiceId, supplierId: order.supplierId };
    }
  }),

  questions: (order, { db, company }) => ({
    async status() {
      const found = await db
        .selectFrom("purchaseOrder")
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
        .selectFrom("purchaseOrder")
        .innerJoin("supplier", "supplier.id", "purchaseOrder.supplierId")
        .innerJoin(
          "supplierLocation as location",
          "location.id",
          "purchaseOrder.supplierLocationId"
        )
        .innerJoin("address", "address.id", "location.addressId")
        .innerJoin(
          "supplierContact as sells",
          "sells.id",
          "purchaseOrder.supplierContactId"
        )
        .innerJoin("contact as seller", "seller.id", "sells.contactId")
        .where("purchaseOrder.id", "=", order.id)
        .where("purchaseOrder.companyId", "=", company.id)
        .select([
          "supplier.name as supplierId",
          "purchaseOrder.supplierReference",
          "seller.fullName as supplierContactId",
          "location.name",
          "address.addressLine1",
          "address.addressLine2",
          "address.city",
          "address.stateProvince"
        ])
        .executeTakeFirstOrThrow();
      const address = { addressLine1, addressLine2, city, stateProvince };
      return { ...found, supplierLocationId: listedLocation(name, address) };
    },
    /** What the order's one line holds of what was `entered`. */
    savedLine: () =>
      db
        .selectFrom("purchaseOrderLine")
        .where("purchaseOrderId", "=", order.id)
        .where("companyId", "=", company.id)
        .select([
          "description",
          "requiredDate",
          "promisedDate",
          "purchaseQuantity",
          "supplierUnitPrice"
        ])
        .executeTakeFirstOrThrow(),
    /** Each line's ordered quantity, price and received quantity. */
    lines: () =>
      db
        .selectFrom("purchaseOrderLine")
        .where("purchaseOrderId", "=", order.id)
        .where("companyId", "=", company.id)
        .select(["purchaseQuantity", "supplierUnitPrice", "quantityReceived"])
        .execute()
  })
});

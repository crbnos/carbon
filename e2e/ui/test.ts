// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  bindRecord,
  type RecordContext,
  test as base
} from "@carbon/testing/helpers";
import { receipt } from "./records/inventory/receipt.ts";
import { shipment } from "./records/inventory/shipment.ts";
import { payment } from "./records/invoicing/payment.ts";
import { purchaseInvoice } from "./records/invoicing/purchase-invoice.ts";
import { salesInvoice } from "./records/invoicing/sales-invoice.ts";
import { part } from "./records/items/part.ts";
import { job } from "./records/production/job.ts";
import { operation } from "./records/production/operation.ts";
import { purchaseOrder } from "./records/purchasing/purchase-order.ts";
import { supplier } from "./records/purchasing/supplier.ts";
import { customer } from "./records/sales/customer.ts";
import { salesOrder } from "./records/sales/sales-order.ts";

export { expect } from "@carbon/testing/helpers";

/** Every record kind, bound to the test: `carbon.part.create(…)`. One line each. */
function bindRecords(context: RecordContext) {
  return {
    customer: bindRecord(customer, context),
    job: bindRecord(job, context),
    operation: bindRecord(operation, context),
    part: bindRecord(part, context),
    payment: bindRecord(payment, context),
    purchaseInvoice: bindRecord(purchaseInvoice, context),
    purchaseOrder: bindRecord(purchaseOrder, context),
    receipt: bindRecord(receipt, context),
    salesInvoice: bindRecord(salesInvoice, context),
    salesOrder: bindRecord(salesOrder, context),
    shipment: bindRecord(shipment, context),
    supplier: bindRecord(supplier, context)
  };
}

export type Carbon = ReturnType<typeof bindRecords>;

/** `@carbon/testing`'s `test`, with the records as `carbon` in every test. */
export const test = base.extend<{ carbon: Carbon }>({
  carbon: async ({ app, mes, ui, db, company }, use) => {
    // oxlint-disable-next-line react-hooks/rules-of-hooks -- an e2e fixture hands its value to use(); it is not a React hook
    await use(bindRecords({ app, mes, ui, db, company }));
  }
});

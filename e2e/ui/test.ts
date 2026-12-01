// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  bindCreate,
  type RecordContext,
  test as base
} from "@carbon/testing/helpers";
import { part } from "./records/items/part.ts";
import { job } from "./records/production/job.ts";
import { operation } from "./records/production/operation.ts";
import { purchaseOrder } from "./records/purchasing/purchase-order.ts";
import { supplier } from "./records/purchasing/supplier.ts";
import { customer } from "./records/sales/customer.ts";
import { salesOrder } from "./records/sales/sales-order.ts";

export { expect } from "@carbon/testing/helpers";

/** Every record a test can start from: `carbon.part.create(…)`. One line each. */
function bindRecords(context: RecordContext) {
  return {
    customer: bindCreate(customer, context),
    job: bindCreate(job, context),
    operation: bindCreate(operation, context),
    part: bindCreate(part, context),
    purchaseOrder: bindCreate(purchaseOrder, context),
    salesOrder: bindCreate(salesOrder, context),
    supplier: bindCreate(supplier, context)
  };
}

export type Carbon = ReturnType<typeof bindRecords>;

/** `@carbon/testing`'s `test`, with the records as `carbon` in every test. */
export const test = base.extend<{ carbon: Carbon }>({
  carbon: async ({ app, ui }, use) => {
    // oxlint-disable-next-line react-hooks/rules-of-hooks -- an e2e fixture hands its value to use(); it is not a React hook
    await use(bindRecords({ app, ui }));
  }
});

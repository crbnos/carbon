// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  bindRecord,
  type RecordContext,
  test as base
} from "@carbon/testing/helpers";
import { receipt } from "./records/inventory/receipt.ts";
import { part } from "./records/items/part.ts";
import { job } from "./records/production/job.ts";
import { purchaseOrder } from "./records/purchasing/purchase-order.ts";
import { supplier } from "./records/purchasing/supplier.ts";

export { expect } from "@carbon/testing/helpers";

/** Every record kind, bound to the test: `erp.part.create(…)`. One line each. */
function bindRecords(context: RecordContext) {
  return {
    job: bindRecord(job, context),
    part: bindRecord(part, context),
    purchaseOrder: bindRecord(purchaseOrder, context),
    receipt: bindRecord(receipt, context),
    supplier: bindRecord(supplier, context)
  };
}

export type Erp = ReturnType<typeof bindRecords>;

/** `@carbon/testing`'s `test`, with the records as `erp` in every test. */
export const test = base.extend<{ erp: Erp }>({
  erp: async ({ app, ui, db, company }, use) => {
    // oxlint-disable-next-line react-hooks/rules-of-hooks -- an e2e fixture hands its value to use(); it is not a React hook
    await use(bindRecords({ app, ui, db, company }));
  }
});

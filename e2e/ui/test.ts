// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  bindCreate,
  type RecordContext,
  test as base
} from "@carbon/testing/helpers";
import { fixedAsset } from "./records/accounting/fixed-asset.ts";
import {
  depreciationRun,
  revenueRun
} from "./records/accounting/period-run.ts";
import { pickingList } from "./records/inventory/picking-list.ts";
import { warehouseTransfer } from "./records/inventory/warehouse-transfer.ts";
import { memo } from "./records/invoicing/memo.ts";
import { purchaseInvoice } from "./records/invoicing/purchase-invoice.ts";
import { part } from "./records/items/part.ts";
import { bulkJobs, job } from "./records/production/job.ts";
import { operationBatch } from "./records/production/operation-batch.ts";
import { operation } from "./records/production/operation.ts";
import { lease } from "./records/purchasing/lease.ts";
import { purchaseOrder } from "./records/purchasing/purchase-order.ts";
import { supplierQuote } from "./records/purchasing/supplier-quote.ts";
import { supplier } from "./records/purchasing/supplier.ts";
import { contract } from "./records/sales/contract.ts";
import { customer } from "./records/sales/customer.ts";
import { quote } from "./records/sales/quote.ts";
import { rentalAgreement } from "./records/sales/rental-agreement.ts";
import { salesOrder } from "./records/sales/sales-order.ts";

export { expect } from "@carbon/testing/helpers";

/** Every record a test can start from: `carbon.part.create(…)`. One line each. */
function bindRecords(context: RecordContext) {
  return {
    bulkJobs: bindCreate(bulkJobs, context),
    contract: bindCreate(contract, context),
    customer: bindCreate(customer, context),
    depreciationRun: bindCreate(depreciationRun, context),
    fixedAsset: bindCreate(fixedAsset, context),
    job: bindCreate(job, context),
    lease: bindCreate(lease, context),
    memo: bindCreate(memo, context),
    operation: bindCreate(operation, context),
    operationBatch: bindCreate(operationBatch, context),
    part: bindCreate(part, context),
    pickingList: bindCreate(pickingList, context),
    purchaseInvoice: bindCreate(purchaseInvoice, context),
    purchaseOrder: bindCreate(purchaseOrder, context),
    quote: bindCreate(quote, context),
    rentalAgreement: bindCreate(rentalAgreement, context),
    revenueRun: bindCreate(revenueRun, context),
    salesOrder: bindCreate(salesOrder, context),
    supplier: bindCreate(supplier, context),
    supplierQuote: bindCreate(supplierQuote, context),
    warehouseTransfer: bindCreate(warehouseTransfer, context)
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

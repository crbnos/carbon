// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  bindCreate,
  faker,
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

/** A supplier as the pickers list it: what a record that buys from one takes. */
type Supplier = { name: string; location: string; contact: string };

/** What the tests of one worker share, made by the first test that needs it. */
interface Shared {
  approvedSupplier?: Promise<Supplier>;
}

export type Carbon = ReturnType<typeof bindRecords> & {
  /**
   * A supplier asked for approval and approved, through its pages, once per
   * worker: approving one takes a test 15 seconds, and only the supplier's own
   * tests are about it.
   */
  approvedSupplier(): Promise<Supplier>;
};

/** `@carbon/testing`'s `test`, with the records as `carbon` in every test. */
export const test = base.extend<{ carbon: Carbon }, { shared: Shared }>({
  shared: [
    // oxlint-disable-next-line no-empty-pattern -- e2e reads what a fixture needs from this pattern
    async ({}, use) => {
      await use({});
    },
    { scope: "worker" }
  ],
  carbon: async ({ app, ui, shared, fakerSeed }, use) => {
    const records = bindRecords({ app, ui });
    const approve = async () => {
      const supplier = await records.supplier.create();
      await supplier.requestApproval();
      await supplier.approve();
      const { name, location, contact } = supplier;
      return { name, location, contact };
    };
    // oxlint-disable-next-line react-hooks/rules-of-hooks -- an e2e fixture hands its value to use(); it is not a React hook
    await use({
      ...records,
      async approvedSupplier() {
        const made = shared.approvedSupplier === undefined;
        shared.approvedSupplier ??= approve();
        const supplier = await shared.approvedSupplier.catch((error) => {
          // The next test tries again.
          shared.approvedSupplier = undefined;
          throw error;
        });
        // What the test makes up next does not depend on whether it made
        // the supplier or found it made.
        if (made) faker.seed(fakerSeed);
        return supplier;
      }
    });
  }
});

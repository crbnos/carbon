// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { env } from "node:process";
import {
  type App,
  bindCreate,
  createApp,
  createUi,
  faker,
  test as base,
  type Ui
} from "@carbon/testing/helpers";
import type { Page } from "@playwright/test";
import { holdCompany } from "./company-lock.ts";
import type { Context, Setup } from "./context.ts";
import { fixedAsset } from "./records/accounting/fixed-asset.ts";
import { periodClose } from "./records/accounting/period-close.ts";
import {
  depreciationRun,
  leaseRun,
  revenueRun
} from "./records/accounting/period-run.ts";
import { pickingList } from "./records/inventory/picking-list.ts";
import { storageUnit } from "./records/inventory/storage-unit.ts";
import { warehouseTransfer } from "./records/inventory/warehouse-transfer.ts";
import { memo } from "./records/invoicing/memo.ts";
import { purchaseInvoice } from "./records/invoicing/purchase-invoice.ts";
import { salesInvoice } from "./records/invoicing/sales-invoice.ts";
import { changeNotice } from "./records/items/change-notice.ts";
import { itemPostingGroup } from "./records/items/item-posting-group.ts";
import { part } from "./records/items/part.ts";
import { service } from "./records/items/service.ts";
import { assemblyInstructions } from "./records/production/assembly-instruction.ts";
import { demandForecast } from "./records/production/demand-forecast.ts";
import { bulkJobs, job } from "./records/production/job.ts";
import { machineTime } from "./records/production/machine-time.ts";
import { operationBatch } from "./records/production/operation-batch.ts";
import { operation } from "./records/production/operation.ts";
import { project } from "./records/projects/project.ts";
import { lease } from "./records/purchasing/lease.ts";
import { purchaseOrder } from "./records/purchasing/purchase-order.ts";
import { supplierQuote } from "./records/purchasing/supplier-quote.ts";
import { supplierType } from "./records/purchasing/supplier-type.ts";
import { supplier } from "./records/purchasing/supplier.ts";
import { inspectionPlan } from "./records/quality/inspection-plan.ts";
import { location } from "./records/resources/location.ts";
import { maintenanceDispatch } from "./records/resources/maintenance-dispatch.ts";
import { process } from "./records/resources/process.ts";
import { training } from "./records/resources/training.ts";
import { workCenter } from "./records/resources/work-center.ts";
import { contract } from "./records/sales/contract.ts";
import { customerPortal } from "./records/sales/customer-portal.ts";
import { customerType } from "./records/sales/customer-type.ts";
import { customer } from "./records/sales/customer.ts";
import { quote } from "./records/sales/quote.ts";
import { rentalAgreement } from "./records/sales/rental-agreement.ts";
import { salesOrder } from "./records/sales/sales-order.ts";
import {
  laborRates,
  serviceJob,
  setLaborRates
} from "./records/service/service-job.ts";
import { apiKey } from "./records/settings/api-key.ts";
import { companySettings } from "./records/settings/company-settings.ts";
import { ssoConnection } from "./records/settings/sso-connection.ee.ts";
import { employeeType } from "./records/users/employee-type.ts";
import { employee } from "./records/users/employee.ts";
import { group } from "./records/users/group.ts";

export { expect } from "@carbon/testing/helpers";

/** Every record a test can start from: `carbon.part.create(…)`. One line each. */
function bindRecords(context: Context) {
  return {
    assemblyInstructions: assemblyInstructions(context),
    apiKey: bindCreate(apiKey, context),
    bulkJobs: bindCreate(bulkJobs, context),
    changeNotice: bindCreate(changeNotice, context),
    contract: bindCreate(contract, context),
    customer: bindCreate(customer, context),
    customerPortal: bindCreate(customerPortal, context),
    customerType: bindCreate(customerType, context),
    demandForecast: bindCreate(demandForecast, context),
    depreciationRun: bindCreate(depreciationRun, context),
    employee: bindCreate(employee, context),
    employeeType: bindCreate(employeeType, context),
    fixedAsset: bindCreate(fixedAsset, context),
    group: bindCreate(group, context),
    inspectionPlan: bindCreate(inspectionPlan, context),
    itemPostingGroup: bindCreate(itemPostingGroup, context),
    job: bindCreate(job, context),
    lease: bindCreate(lease, context),
    leaseRun: bindCreate(leaseRun, context),
    location: bindCreate(location, context),
    machineTime: machineTime(context),
    memo: bindCreate(memo, context),
    maintenanceDispatch: bindCreate(maintenanceDispatch, context),
    operation: bindCreate(operation, context),
    operationBatch: bindCreate(operationBatch, context),
    part: bindCreate(part, context),
    periodClose: bindCreate(periodClose, context),
    pickingList: bindCreate(pickingList, context),
    process: bindCreate(process, context),
    project: bindCreate(project, context),
    purchaseInvoice: bindCreate(purchaseInvoice, context),
    purchaseOrder: bindCreate(purchaseOrder, context),
    quote: bindCreate(quote, context),
    rentalAgreement: bindCreate(rentalAgreement, context),
    revenueRun: bindCreate(revenueRun, context),
    salesInvoice: bindCreate(salesInvoice, context),
    salesOrder: bindCreate(salesOrder, context),
    service: bindCreate(service, context),
    settings: companySettings(context),
    serviceJob: bindCreate(serviceJob, context),
    ssoConnection: bindCreate(ssoConnection, context),
    storageUnit: bindCreate(storageUnit, context),
    supplier: bindCreate(supplier, context),
    supplierQuote: bindCreate(supplierQuote, context),
    supplierType: bindCreate(supplierType, context),
    training: bindCreate(training, context),
    warehouseTransfer: bindCreate(warehouseTransfer, context),
    workCenter: bindCreate(workCenter, context)
  };
}

/** A supplier as the pickers list it: what a record that buys from one takes. */
type Supplier = { name: string; location: string; contact: string };

/** What the tests of one worker share, each made by the first test that
 *  needs it: the setup records and the approved supplier. */
type Shared = {
  [Name in keyof Setup]?: ReturnType<Setup[Name]>;
} & { approvedSupplier?: Promise<Supplier> };

export type Carbon = ReturnType<typeof bindRecords> & {
  /** What a new company lacks, made once per worker: `carbon.setup.workCenter()`. */
  setup: Setup;
  /**
   * A supplier asked for approval and approved, through its pages, once per
   * worker: approving one takes a test 15 seconds, and only the supplier's own
   * tests are about it.
   */
  approvedSupplier(): Promise<Supplier>;
  /**
   * Someone else, in a browser of their own: their own cookies, so signing
   * them in leaves the test's user signed in on `page`. Signed out until they
   * join from an invite (`join` in records/users/employee.ts) or sign up.
   * Their browser closes with the test.
   */
  someoneElse(): Promise<Someone>;
};

/** Another person at the app, with the records bound to their own page. */
export type Someone = ReturnType<typeof bindRecords> & {
  page: Page;
  ui: Ui;
  app: App;
};

/** The run's company lock folder (`company-lock.ts`), set by the config. */
function companyLock() {
  const folder = env.CARBON_TEST_COMPANY_LOCK;
  if (!folder) throw new Error("CARBON_TEST_COMPANY_LOCK is not set");
  return folder;
}

/** `@carbon/testing`'s `test`, with the records as `carbon` in every test. */
export const test = base.extend<
  { carbon: Carbon; company: void },
  { shared: Shared; companyAlone: () => Promise<void> }
>({
  // Each test holds the company, shared, or alone when it changes the
  // company's settings (`*.settings.e2e.ts`). The wait has a time of its own:
  // a test that is alone waits for the longest test running.
  company: [
    async ({ companyAlone }, use, testInfo) => {
      if (/\.settings\.e2e\.ts$/.test(testInfo.file)) {
        await companyAlone();
        await use();
        return;
      }
      const release = await holdCompany(companyLock(), { alone: false });
      try {
        // oxlint-disable-next-line react-hooks/rules-of-hooks -- a Playwright fixture hands its value to use(); it is not a React hook
        await use();
      } finally {
        await release();
      }
    },
    { auto: true, timeout: 600_000 }
  ],
  // The settings worker takes the company alone at its first test and keeps
  // it until it has run them all: taking it per test made the other workers
  // finish their tests and wait, once for each settings test.
  companyAlone: [
    // oxlint-disable-next-line no-empty-pattern -- Playwright reads what a fixture needs from this pattern
    async ({}, use) => {
      let release: (() => Promise<void>) | undefined;
      await use(async () => {
        release ??= await holdCompany(companyLock(), { alone: true });
      });
      await release?.();
    },
    { scope: "worker" }
  ],
  shared: [
    // oxlint-disable-next-line no-empty-pattern -- Playwright reads what a fixture needs from this pattern
    async ({}, use) => {
      await use({});
    },
    { scope: "worker" }
  ],
  carbon: async (
    { page, baseURL, ui, shared, fakerSeed, browser, locale },
    use
  ) => {
    /** Makes `name` once per worker; a failure lets the next test try again. */
    async function once<Name extends keyof Shared>(
      name: Name,
      make: () => NonNullable<Shared[Name]>
    ): Promise<Awaited<NonNullable<Shared[Name]>>> {
      const made = shared[name] === undefined;
      const pending = (shared[name] ??= make());
      try {
        return await pending;
      } catch (error) {
        shared[name] = undefined;
        throw error;
      } finally {
        // What the test makes up next does not depend on whether it made the
        // record or found it made.
        if (made) faker.seed(fakerSeed);
      }
    }

    const setup: Setup = {
      customerType: () =>
        once(
          "customerType",
          async () => (await records.customerType.create()).name
        ),
      supplierType: () =>
        once(
          "supplierType",
          async () => (await records.supplierType.create()).name
        ),
      itemPostingGroup: () =>
        once(
          "itemPostingGroup",
          async () => (await records.itemPostingGroup.create()).name
        ),
      process: () =>
        once("process", async () => (await records.process.create()).name),
      workCenter: () =>
        once("workCenter", async () => {
          const made = await records.workCenter.create({
            process: await setup.process()
          });
          return { name: made.name, process: made.process };
        }),
      storageUnit: () =>
        once(
          "storageUnit",
          async () => (await records.storageUnit.create()).name
        ),
      laborRates: () =>
        once("laborRates", async () => {
          const app = createApp(page, baseURL ?? "");
          await setLaborRates({ app, ui }, laborRates);
          return laborRates;
        })
    };
    const records = bindRecords({
      app: createApp(page, baseURL ?? ""),
      ui,
      setup
    });

    const others: Awaited<ReturnType<typeof browser.newContext>>[] = [];
    const someoneElse = async (): Promise<Someone> => {
      // Not the suite's saved session, which a context made here would get.
      const context = await browser.newContext({
        baseURL,
        locale,
        storageState: { cookies: [], origins: [] }
      });
      others.push(context);
      const theirs = await context.newPage();
      const theirUi = createUi(theirs);
      const theirApp = createApp(theirs, baseURL ?? "");
      return {
        ...bindRecords({ app: theirApp, ui: theirUi, setup }),
        page: theirs,
        ui: theirUi,
        app: theirApp
      };
    };

    // oxlint-disable-next-line react-hooks/rules-of-hooks -- a Playwright fixture hands its value to use(); it is not a React hook
    await use({
      ...records,
      setup,
      someoneElse,
      approvedSupplier: () =>
        once("approvedSupplier", async () => {
          const supplier = await records.supplier.create();
          await supplier.requestApproval();
          await supplier.approve();
          const { name, location, contact } = supplier;
          return { name, location, contact };
        })
    });
    await Promise.all(others.map((context) => context.close()));
  }
});

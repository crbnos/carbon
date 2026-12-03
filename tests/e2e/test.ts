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
import type { Context, Setup } from "./context.ts";
import { fixedAsset } from "./records/accounting/fixed-asset.ts";
import { periodClose } from "./records/accounting/period-close.ts";
import {
  depreciationRun,
  leaseRun,
  revenueRun
} from "./records/accounting/period-run.ts";
import { kanban } from "./records/inventory/kanban.ts";
import { pickingList } from "./records/inventory/picking-list.ts";
import { storageType } from "./records/inventory/storage-type.ts";
import {
  storageUnit,
  storageUnitImport
} from "./records/inventory/storage-unit.ts";
import { warehouseTransfer } from "./records/inventory/warehouse-transfer.ts";
import { memo } from "./records/invoicing/memo.ts";
import { purchaseInvoice } from "./records/invoicing/purchase-invoice.ts";
import { salesInvoice } from "./records/invoicing/sales-invoice.ts";
import { changeNotice } from "./records/items/change-notice.ts";
import { itemPostingGroup } from "./records/items/item-posting-group.ts";
import { part } from "./records/items/part.ts";
import { service } from "./records/items/service.ts";
import { setUpCompany, signIn, signUp } from "./records/onboarding.ts";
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
    kanban: bindCreate(kanban, context),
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
    storageType: bindCreate(storageType, context),
    storageUnit: bindCreate(storageUnit, context),
    storageUnitImport: bindCreate(storageUnitImport, context),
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

/** A new address for a worker's person: a plus alias of the test user's, so
 *  their mail reaches the run's mailbox. */
function workerEmail(workerIndex: number) {
  const email = env.CARBON_TEST_EMAIL ?? "test@carbon.ms";
  const [local, domain] = email.split("@");
  return `${local}+w${workerIndex}-${crypto.randomUUID().slice(0, 8)}@${domain}`;
}

/** `@carbon/testing`'s `test`, with the records as `carbon` in every test. */
export const test = base.extend<{ carbon: Carbon }, { shared: Shared }>({
  // Each worker signs a new person up and sets up their company, so no test
  // waits for or disturbs a test in another worker: a worker's tests run one
  // after another, and a test that changes a setting puts it back.
  workerSession: [
    async ({ browser }, use, workerInfo) => {
      const started = performance.now();
      const { baseURL, locale, reducedMotion } = workerInfo.project.use;
      const context = await browser.newContext({
        baseURL,
        locale,
        reducedMotion
      });
      const page = await context.newPage();
      const made = { app: createApp(page, baseURL ?? ""), ui: createUi(page) };
      if (env.CARBON_TEST_MAIL_URL) {
        await signUp(page, made, workerEmail(workerInfo.workerIndex));
        await setUpCompany(page, made);
      } else {
        // Another instance (CARBON_TEST_ERP_URL) has no mailbox to sign up
        // through: its workers share the test user's company.
        await signIn(page, made, env.CARBON_TEST_EMAIL ?? "");
      }
      const session = await context.storageState();
      await context.close();
      console.log(
        `worker ${workerInfo.workerIndex}: company set up in ${Math.round(performance.now() - started) / 1000} s`
      );
      await use(session);
    },
    { scope: "worker", timeout: 180_000 }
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

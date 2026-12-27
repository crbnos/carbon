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
import type { Browser, Context, Setup } from "./context.ts";
import { FixedAsset } from "./records/accounting/fixed-asset.ts";
import { PeriodClose } from "./records/accounting/period-close.ts";
import {
  DepreciationRun,
  LeaseRun,
  RevenueRun
} from "./records/accounting/period-run.ts";
import { Kanban } from "./records/inventory/kanban.ts";
import { PickingList } from "./records/inventory/picking-list.ts";
import { StorageType } from "./records/inventory/storage-type.ts";
import {
  StorageUnit,
  StorageUnitImport
} from "./records/inventory/storage-unit.ts";
import { WarehouseTransfer } from "./records/inventory/warehouse-transfer.ts";
import { Memo } from "./records/invoicing/memo.ts";
import { PurchaseInvoice } from "./records/invoicing/purchase-invoice.ts";
import { SalesInvoice } from "./records/invoicing/sales-invoice.ts";
import { ChangeNotice } from "./records/items/change-notice.ts";
import { ItemPostingGroup } from "./records/items/item-posting-group.ts";
import { Part } from "./records/items/part.ts";
import { Service } from "./records/items/service.ts";
import { UnitOfMeasure } from "./records/items/unit-of-measure.ts";
import { setUpCompany, signIn, signUp } from "./records/onboarding.ts";
import { assemblyInstructions } from "./records/production/assembly-instruction.ts";
import { DemandForecast } from "./records/production/demand-forecast.ts";
import { BulkJobs, Job, ReworkJob } from "./records/production/job.ts";
import { machineTime } from "./records/production/machine-time.ts";
import { OperationBatch } from "./records/production/operation-batch.ts";
import { Operation } from "./records/production/operation.ts";
import { Project } from "./records/projects/project.ts";
import { Lease } from "./records/purchasing/lease.ts";
import { PurchaseOrder } from "./records/purchasing/purchase-order.ts";
import { SupplierQuote } from "./records/purchasing/supplier-quote.ts";
import { SupplierType } from "./records/purchasing/supplier-type.ts";
import { Supplier } from "./records/purchasing/supplier.ts";
import { InspectionPlan } from "./records/quality/inspection-plan.ts";
import { Location } from "./records/resources/location.ts";
import { MaintenanceDispatch } from "./records/resources/maintenance-dispatch.ts";
import { Process } from "./records/resources/process.ts";
import { Training } from "./records/resources/training.ts";
import { WorkCenter } from "./records/resources/work-center.ts";
import { Contract } from "./records/sales/contract.ts";
import { CustomerPortal } from "./records/sales/customer-portal.ts";
import { CustomerType } from "./records/sales/customer-type.ts";
import { Customer } from "./records/sales/customer.ts";
import { Quote } from "./records/sales/quote.ts";
import { RentalAgreement } from "./records/sales/rental-agreement.ts";
import { SalesOrder } from "./records/sales/sales-order.ts";
import {
  laborRates,
  ServiceJob,
  setLaborRates
} from "./records/service/service-job.ts";
import { ApiKey } from "./records/settings/api-key.ts";
import { companySettings } from "./records/settings/company-settings.ts";
import { SsoConnection } from "./records/settings/sso-connection.ee.ts";
import { EmployeeType } from "./records/users/employee-type.ts";
import { Employee } from "./records/users/employee.ts";
import { Group } from "./records/users/group.ts";

export { expect } from "@carbon/testing/helpers";

/** Every record a test can start from: `carbon.part.create(…)`. One line each. */
function bindRecords(context: Context) {
  return {
    assemblyInstructions: assemblyInstructions(context),
    apiKey: bindCreate(ApiKey, context),
    bulkJobs: bindCreate(BulkJobs, context),
    reworkJob: bindCreate(ReworkJob, context),
    changeNotice: bindCreate(ChangeNotice, context),
    contract: bindCreate(Contract, context),
    customer: bindCreate(Customer, context),
    customerPortal: bindCreate(CustomerPortal, context),
    customerType: bindCreate(CustomerType, context),
    demandForecast: bindCreate(DemandForecast, context),
    depreciationRun: bindCreate(DepreciationRun, context),
    employee: bindCreate(Employee, context),
    employeeType: bindCreate(EmployeeType, context),
    fixedAsset: bindCreate(FixedAsset, context),
    group: bindCreate(Group, context),
    inspectionPlan: bindCreate(InspectionPlan, context),
    itemPostingGroup: bindCreate(ItemPostingGroup, context),
    job: bindCreate(Job, context),
    kanban: bindCreate(Kanban, context),
    lease: bindCreate(Lease, context),
    leaseRun: bindCreate(LeaseRun, context),
    location: bindCreate(Location, context),
    machineTime: machineTime(context),
    memo: bindCreate(Memo, context),
    maintenanceDispatch: bindCreate(MaintenanceDispatch, context),
    operation: bindCreate(Operation, context),
    operationBatch: bindCreate(OperationBatch, context),
    part: bindCreate(Part, context),
    periodClose: bindCreate(PeriodClose, context),
    pickingList: bindCreate(PickingList, context),
    process: bindCreate(Process, context),
    project: bindCreate(Project, context),
    purchaseInvoice: bindCreate(PurchaseInvoice, context),
    purchaseOrder: bindCreate(PurchaseOrder, context),
    quote: bindCreate(Quote, context),
    rentalAgreement: bindCreate(RentalAgreement, context),
    revenueRun: bindCreate(RevenueRun, context),
    salesInvoice: bindCreate(SalesInvoice, context),
    salesOrder: bindCreate(SalesOrder, context),
    service: bindCreate(Service, context),
    settings: companySettings(context),
    serviceJob: bindCreate(ServiceJob, context),
    ssoConnection: bindCreate(SsoConnection, context),
    storageType: bindCreate(StorageType, context),
    storageUnit: bindCreate(StorageUnit, context),
    storageUnitImport: bindCreate(StorageUnitImport, context),
    supplier: bindCreate(Supplier, context),
    supplierQuote: bindCreate(SupplierQuote, context),
    supplierType: bindCreate(SupplierType, context),
    training: bindCreate(Training, context),
    unitOfMeasure: bindCreate(UnitOfMeasure, context),
    warehouseTransfer: bindCreate(WarehouseTransfer, context),
    workCenter: bindCreate(WorkCenter, context)
  };
}

/** A supplier as the pickers list it: what a record that buys from one takes. */
type ApprovedSupplier = { name: string; location: string; contact: string };

/** What the tests of one worker share, each made by the first test that
 *  needs it: the setup records and the approved supplier. */
type Shared = {
  [Name in keyof Setup]?: ReturnType<Setup[Name]>;
} & { approvedSupplier?: Promise<ApprovedSupplier> };

type Records = ReturnType<typeof bindRecords>;

/**
 * A person at the app in a browser of their own: its page, how a test uses it
 * (`ui`, `app`), and every record bound to it (`them.salesOrder.create()`).
 * `carbon` is the test's user; `carbon.browser.new()` makes another, signed
 * out, beside it.
 */
export interface Actor extends Records {}
export class Actor implements Browser {
  readonly ui: Ui;
  readonly app: App;

  constructor(
    readonly page: Page,
    baseURL: string,
    /** What a new company lacks, made once per worker: `carbon.setup.workCenter()`. */
    readonly setup: Setup,
    /** A browser of its own, beside the test's: `carbon.browser.new()`. */
    readonly browser: Context["browser"],
    public signedIn: boolean
  ) {
    this.ui = createUi(page);
    this.app = createApp(page, baseURL);
    Object.assign(
      this,
      bindRecords({ app: this.app, ui: this.ui, setup, browser })
    );
  }
}

/** The test's user. */
export type Carbon = Actor & {
  /**
   * A supplier asked for approval and approved, through its pages, once per
   * worker: approving one takes a test 15 seconds, and only the supplier's own
   * tests are about it.
   */
  approvedSupplier(): Promise<ApprovedSupplier>;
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
    { page, baseURL, shared, fakerSeed, browser, locale },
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
        once("customerType", async () => (await me.customerType.create()).name),
      supplierType: () =>
        once("supplierType", async () => (await me.supplierType.create()).name),
      itemPostingGroup: () =>
        once(
          "itemPostingGroup",
          async () => (await me.itemPostingGroup.create()).name
        ),
      process: () =>
        once("process", async () => (await me.process.create()).name),
      workCenter: () =>
        once("workCenter", async () => {
          const made = await me.workCenter.create({
            process: await setup.process()
          });
          return { name: made.name, process: made.process };
        }),
      storageUnit: () =>
        once("storageUnit", async () => (await me.storageUnit.create()).name),
      laborRates: () =>
        once("laborRates", async () => {
          await setLaborRates(me, laborRates);
          return laborRates;
        })
    };
    const others: Awaited<ReturnType<typeof browser.newContext>>[] = [];
    const browsers: Context["browser"] = {
      new: async () => {
        // Not the suite's saved session, which a context made here would get.
        const context = await browser.newContext({
          baseURL,
          locale,
          storageState: { cookies: [], origins: [] }
        });
        others.push(context);
        return new Actor(
          await context.newPage(),
          baseURL ?? "",
          setup,
          browsers,
          false
        );
      }
    };
    const me = new Actor(page, baseURL ?? "", setup, browsers, true);

    // oxlint-disable-next-line react-hooks/rules-of-hooks -- a Playwright fixture hands its value to use(); it is not a React hook
    await use(
      Object.assign(me, {
        approvedSupplier: () =>
          once("approvedSupplier", async () => {
            const supplier = await me.supplier.create();
            await supplier.requestApproval();
            await supplier.approve();
            const { name, location, contact } = supplier;
            return { name, location, contact };
          })
      })
    );
    await Promise.all(others.map((context) => context.close()));
  }
});

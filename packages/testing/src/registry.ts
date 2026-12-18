// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Every test id in Carbon, by what it is on. The app puts them on elements as
 * `data-testid` and end-to-end tests find elements by them, so both read this
 * one list: rename or remove a name and the app and the tests stop compiling
 * together. A name is `<record>` or `<record>.<verb>`. Add one when a test
 * first needs it.
 */
export const TestRegistry = {
  /** A button or menu item that starts an action. `submit` is the one that goes
   *  ahead in a form or dialog. */
  action: [
    "job.addOperation",
    "job.cancel",
    "job.complete",
    "job.receive",
    "job.release",
    "operation.logCompleted",
    "operation.openInMes",
    "operation.showLabor",
    "operation.start",
    "payment.post",
    "purchaseInvoice.pay",
    "purchaseInvoice.post",
    "purchaseOrder.addLine",
    "purchaseOrder.finalize",
    "purchaseOrder.invoice",
    "purchaseOrder.receive",
    "receipt.post",
    "salesInvoice.pay",
    "salesInvoice.post",
    "salesOrder.addLine",
    "salesOrder.confirm",
    "salesOrder.ship",
    "serviceJob.addEstimateLine",
    "serviceJob.logTime",
    "shipment.invoice",
    "shipment.post",
    "submit",
    "supplier.approve",
    "supplier.requestApproval"
  ],
  /** A modal's or drawer's content. */
  dialog: [
    "approval.decide",
    "job.cancel",
    "job.release",
    "payment.void",
    "purchaseInvoice.post",
    "purchaseInvoice.postingDate",
    "purchaseOrder.finalize",
    "receipt.post",
    "salesInvoice.post",
    "salesOrder.confirm",
    "shipment.post"
  ],
  /** A `ValidatedForm`. */
  form: [
    "accounting.activation",
    "apiKey",
    "approvalRule",
    "changeNotice",
    "changeNotice.affectedItem",
    "contract",
    "contract.cancel",
    "contractLine.build",
    "customer",
    "customer.contact",
    "customer.location",
    "customerPortal",
    "customerType",
    "demandForecast",
    "employee",
    "employee.access",
    "employeeType",
    "fixedAsset",
    "fixedAsset.capitalize",
    "fixedAsset.register",
    "group",
    "inspectionPlan",
    "inventoryAdjustment",
    "issue.association",
    "itemPostingGroup",
    "job",
    "job.bulk",
    "job.complete",
    "job.material",
    "job.operation",
    "job.receive",
    "kanban",
    "lease",
    "lease.asset",
    "location",
    "login",
    "maintenanceDispatch",
    "materialRequest",
    "memo",
    "method.material",
    "onboarding.company",
    "onboarding.user",
    "operation.issue",
    "operation.quantity",
    "operation.step",
    "part",
    "part.costing",
    "part.inspection",
    "part.planning",
    "part.purchasing",
    "part.supersession",
    "payment",
    "process",
    "project",
    "purchaseInvoice",
    "purchaseInvoice.delivery",
    "purchaseInvoice.line",
    "purchaseOrder",
    "purchaseOrder.line",
    "quote",
    "quote.line",
    "rentalAgreement",
    "salesInvoice",
    "salesInvoice.line",
    "salesOrder",
    "salesOrder.line",
    "service",
    "settings.deliveryDateControl",
    "settings.incompletePickingListPolicy",
    "settings.leasePolicy",
    "settings.returnPickedMaterialTiming",
    "serviceJob",
    "serviceJob.estimateLine",
    "serviceJob.time",
    "sso.connection",
    "sso.domain",
    "stockTransfer.line",
    "storageType",
    "storageUnit",
    "supplier",
    "supplier.contact",
    "supplier.location",
    "supplier.part",
    "supplierQuote",
    "supplierQuote.line",
    "supplierType",
    "training",
    "unitOfMeasure",
    "warehouseTransfer",
    "warehouseTransfer.line",
    "workCenter"
  ]
} as const;

type Registry = typeof TestRegistry;

/** What an id is on. A field is named by its key in the form's validator. */
export type TestIdKind = keyof Registry | "field";

/** The names of a kind: `TestIdName<"dialog">` is `"job.release" | …`. */
export type TestIdName<Kind extends TestIdKind> = Kind extends keyof Registry
  ? Registry[Kind][number]
  : string;

/**
 * The test id an element carries, such as `dialog:job.release`:
 *
 *   <Button data-testid={getTestId("action", "job.release")}>
 *   <FormControl data-testid={getTestId("field", name)}>
 */
export function getTestId<
  Kind extends TestIdKind,
  Name extends TestIdName<Kind>
>(kind: Kind, name: Name): `${Kind}:${Name}` {
  return `${kind}:${name}`;
}

/**
 * Set on `<html>` by `AppState` in @carbon/react. `hydrated` is there once the
 * page is hydrated. `location` holds the key of the location React last put on
 * screen: React Router changes the URL and goes idle before React commits the
 * page, which it renders in a transition, so until the two keys match the page
 * still shows the last one. A test reads whether the app is idle from React
 * Router's own state and this, and whether a save ended from `aria-busy`
 * (`ui.ts`).
 */
export const appStateAttributes = {
  hydrated: "data-app-hydrated",
  location: "data-app-location"
} as const;

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// The postings `@carbon/jobs`, `@carbon/ee` and MES call, which cannot import
// the ERP (`@carbon/api/postings.server`; MES through
// `api+/internal.postings.$name.ts`). Registered by `carbon.server.ts`. A
// posting with a client checks the caller behind it against the posting's
// permission first, on the input as its schema parses it; without a client it
// runs as the system.

import {
  batchOperationsInput,
  completeIssueWithDispositionInput,
  createInput,
  MES_POSTING_PERMISSIONS,
  issueInput,
  ownTimeRule,
  postInventoryAdjustmentInput,
  postMaintenanceEventInput,
  postPickingInput,
  postProductionEventInput,
  postServiceJobInput,
  postTimesheetInput,
  recalculateInput,
  saveTimesheetEntryInput,
  submitTimesheetWeekInput,
  triggerCorrectionInput,
  triggerReworkInput
} from "@carbon/api/postings";
import type { Postings } from "@carbon/api/postings.server";
import { importBankStatementLines } from "./accounting/accounting.server";
import * as accounting from "./accounting/accounting.service";
import * as inventory from "./inventory/inventory.service";
import * as invoicing from "./invoicing/invoicing.service";
import * as production from "./production/production.service";
import * as projects from "./projects/projects.service";
import * as purchasing from "./purchasing/purchasing.service";
import * as quality from "./quality/quality.server";
import * as qualityService from "./quality/quality.service";
import * as resources from "./resources/resources.service";
import * as sales from "./sales/sales.service";
import * as service from "./service/service.service";
import * as shared from "./shared/shared.service";
import { invokePosting } from "./shared/shared.service";

/**
 * The permission each posting checks a caller's client against; one MES calls
 * is the very rule MES gates its route with. Checked by
 * `apps/erp/app/modules/shared/shared.posting-permissions.test.ts`.
 */
export const postingPermissions = {
  ...MES_POSTING_PERMISSIONS,
  "post-sales-invoice": invoicing.postSalesInvoicePermission,
  "post-purchase-invoice": invoicing.postPurchaseInvoicePermission,
  "post-receipt": inventory.postReceiptPermission,
  "post-shipment": inventory.postShipmentPermission,
  "post-payment": invoicing.postPaymentPermission,
  "post-charge": accounting.postChargePermission,
  "import-bank-statement-lines": importBankStatementLines.permission,
  "update-purchased-prices": purchasing.updatePurchasedPricesPermission,
  "kanban-replenish": inventory.replenishKanbanPermission,
  "create-rental-invoices": sales.createRentalInvoicesPermission,
  "check-sales-order-delivery-dates":
    sales.checkSalesOrderDeliveryDatesPermission,
  "create-contract-invoices": sales.createContractInvoicesPermission,
  "create-project-billing-invoices":
    sales.createProjectBillingInvoicesPermission,
  "create-lease-invoices": purchasing.createLeaseInvoicesPermission,
  "propose-revenue-recognition-run":
    accounting.proposeRevenueRecognitionRunPermission,
  "post-project-burden": projects.postProjectBurdenPermission,
  "post-picking": inventory.postPickingPermission,
  create: shared.createDocumentPermission,
  "complete-issue-with-disposition":
    qualityService.completeIssueWithDispositionPermission,
  // Your own time needs company membership, as the ERP's My Time has it.
  "save-timesheet-entry": ownTimeRule(projects.saveTimesheetEntryPermission),
  "submit-timesheet-week": ownTimeRule(projects.submitTimesheetWeekPermission),
  "post-timesheet": projects.postTimesheetPermission
};

export const postings: Postings = {
  "post-sales-invoice": (handles, input) =>
    invokePosting(
      handles,
      "post-sales-invoice",
      input,
      invoicing.postSalesInvoice,
      {
        as: postingPermissions["post-sales-invoice"],
        schema: invoicing.postSalesInvoiceInput,
        // A past date needs Edit on Journal Entries, decided by the body.
        callerGrants: true
      }
    ),
  "post-purchase-invoice": (handles, input) =>
    invokePosting(
      handles,
      "post-purchase-invoice",
      input,
      invoicing.postPurchaseInvoice,
      {
        as: postingPermissions["post-purchase-invoice"],
        schema: invoicing.postPurchaseInvoiceInput,
        // A past date needs Edit on Journal Entries, decided by the body.
        callerGrants: true
      }
    ),
  "post-receipt": (handles, input) =>
    invokePosting(handles, "post-receipt", input, inventory.postReceipt, {
      as: postingPermissions["post-receipt"],
      schema: inventory.postReceiptInput
    }),
  "post-shipment": (handles, input) =>
    invokePosting(handles, "post-shipment", input, inventory.postShipment, {
      as: postingPermissions["post-shipment"],
      schema: inventory.postShipmentInput
    }),
  "post-payment": (handles, input) =>
    invokePosting(handles, "post-payment", input, invoicing.postPayment, {
      as: postingPermissions["post-payment"],
      schema: invoicing.postPaymentInput,
      // A void's past date needs Edit on Journal Entries, decided by the body.
      callerGrants: true
    }),
  "post-charge": (handles, input) =>
    invokePosting(handles, "post-charge", input, accounting.postCharge, {
      as: postingPermissions["post-charge"],
      schema: accounting.postChargeInput
    }),
  "import-bank-statement-lines": (handles, input) =>
    invokePosting(
      handles,
      "import-bank-statement-lines",
      input,
      async (ctx, raw) => {
        // The operation validates provider input even for a system posting.
        const result = await importBankStatementLines(ctx, raw);
        if (result.isErr()) throw result.error;
        return result.value;
      },
      {
        as: postingPermissions["import-bank-statement-lines"],
        schema: importBankStatementLines.input
      }
    ),
  "update-purchased-prices": (handles, input) =>
    invokePosting(
      handles,
      "update-purchased-prices",
      input,
      purchasing.updatePurchasedPrices,
      {
        as: postingPermissions["update-purchased-prices"],
        schema: purchasing.updatePurchasedPricesInput
      }
    ),
  "kanban-replenish": (handles, input) =>
    invokePosting(
      handles,
      "kanban-replenish",
      input,
      inventory.replenishKanban,
      {
        as: postingPermissions["kanban-replenish"],
        schema: inventory.kanbanReplenishInput
      }
    ),
  "check-sales-order-delivery-dates": (handles, input) =>
    invokePosting(
      handles,
      "check-sales-order-delivery-dates",
      input,
      sales.checkSalesOrderDeliveryDates,
      {
        as: postingPermissions["check-sales-order-delivery-dates"],
        schema: sales.checkSalesOrderDeliveryDatesInput
      }
    ),
  "create-rental-invoices": (handles, input) =>
    invokePosting(
      handles,
      "create-rental-invoices",
      input,
      sales.createRentalInvoices,
      {
        as: postingPermissions["create-rental-invoices"],
        schema: sales.createRentalInvoicesInput
      }
    ),
  "create-contract-invoices": (handles, input) =>
    invokePosting(
      handles,
      "create-contract-invoices",
      input,
      sales.createContractInvoices,
      {
        as: postingPermissions["create-contract-invoices"],
        schema: sales.createContractInvoicesInput
      }
    ),
  "create-project-billing-invoices": (handles, input) =>
    invokePosting(
      handles,
      "create-project-billing-invoices",
      input,
      sales.createProjectBillingInvoices,
      {
        as: postingPermissions["create-project-billing-invoices"],
        schema: sales.createProjectBillingInvoicesInput
      }
    ),
  "create-lease-invoices": (handles, input) =>
    invokePosting(
      handles,
      "create-lease-invoices",
      input,
      purchasing.createLeaseInvoices,
      {
        as: postingPermissions["create-lease-invoices"],
        schema: purchasing.createLeaseInvoicesInput
      }
    ),
  "propose-revenue-recognition-run": (handles, input) =>
    invokePosting(
      handles,
      "propose-revenue-recognition-run",
      input,
      accounting.proposeRevenueRecognitionRun,
      {
        as: postingPermissions["propose-revenue-recognition-run"],
        schema: accounting.proposeRevenueRecognitionRunInput
      }
    ),
  "post-project-burden": (handles, input) =>
    invokePosting(
      handles,
      "post-project-burden",
      input,
      projects.postProjectBurden,
      {
        as: postingPermissions["post-project-burden"],
        schema: projects.postProjectBurdenInput
      }
    ),
  issue: (handles, input) =>
    invokePosting(handles, "issue", input, inventory.issueMaterial, {
      as: postingPermissions.issue,
      schema: issueInput
    }),
  "post-picking": (handles, input) =>
    invokePosting(handles, "post-picking", input, inventory.postPicking, {
      as: postingPermissions["post-picking"],
      schema: postPickingInput
    }),
  "post-production-event": (handles, input) =>
    invokePosting(
      handles,
      "post-production-event",
      input,
      production.postProductionEvent,
      {
        as: postingPermissions["post-production-event"],
        schema: postProductionEventInput
      }
    ),
  "post-maintenance-event": (handles, input) =>
    invokePosting(
      handles,
      "post-maintenance-event",
      input,
      resources.postMaintenanceEvent,
      {
        as: postingPermissions["post-maintenance-event"],
        schema: postMaintenanceEventInput
      }
    ),
  "post-service-job": (handles, input) =>
    invokePosting(handles, "post-service-job", input, service.postServiceJob, {
      as: postingPermissions["post-service-job"],
      schema: postServiceJobInput
    }),
  "post-inventory-adjustment": (handles, input) =>
    invokePosting(
      handles,
      "post-inventory-adjustment",
      input,
      inventory.postInventoryAdjustment,
      {
        as: postingPermissions["post-inventory-adjustment"],
        schema: postInventoryAdjustmentInput
      }
    ),
  create: (handles, input) =>
    invokePosting(handles, "create", input, shared.createDocument, {
      as: postingPermissions.create,
      schema: createInput
    }),
  "batch-operations": (handles, input) =>
    invokePosting(
      handles,
      "batch-operations",
      input,
      production.batchOperation,
      {
        as: postingPermissions["batch-operations"],
        schema: batchOperationsInput
      }
    ),
  recalculate: (handles, input) =>
    invokePosting(
      handles,
      "recalculate",
      input,
      production.recalculateRequirements,
      { as: postingPermissions.recalculate, schema: recalculateInput }
    ),
  // The ERP's own Reject Lot operation, so a lot rejected on the shop floor
  // writes stock off and opens its NCR exactly as one rejected in the ERP.
  "reject-inspection": (handles, input) =>
    invokePosting(
      handles,
      "reject-inspection",
      input,
      async (ctx, raw) => {
        const result = await quality.rejectInspection(ctx, raw);
        if (result.isErr()) throw result.error;
        return result.value;
      },
      {
        as: postingPermissions["reject-inspection"],
        schema: quality.rejectInspection.input
      }
    ),
  // An integration that owns an issue's outcome (Mount) completes it with the
  // disposition it decided, through the same close as the Complete button.
  "complete-issue-with-disposition": (handles, input) =>
    invokePosting(
      handles,
      "complete-issue-with-disposition",
      input,
      qualityService.completeIssueWithDisposition,
      {
        as: postingPermissions["complete-issue-with-disposition"],
        schema: completeIssueWithDispositionInput
      }
    ),
  "trigger-rework": (handles, input) =>
    invokePosting(handles, "trigger-rework", input, production.triggerRework, {
      as: postingPermissions["trigger-rework"],
      schema: triggerReworkInput
    }),
  "trigger-correction": (handles, input) =>
    invokePosting(
      handles,
      "trigger-correction",
      input,
      production.triggerCorrection,
      {
        as: postingPermissions["trigger-correction"],
        schema: triggerCorrectionInput
      }
    ),
  "save-timesheet-entry": (handles, input) =>
    invokePosting(
      handles,
      "save-timesheet-entry",
      input,
      projects.saveTimesheetEntry,
      {
        as: postingPermissions["save-timesheet-entry"],
        schema: saveTimesheetEntryInput
      }
    ),
  "submit-timesheet-week": (handles, input) =>
    invokePosting(
      handles,
      "submit-timesheet-week",
      input,
      projects.submitTimesheetWeek,
      {
        as: postingPermissions["submit-timesheet-week"],
        schema: submitTimesheetWeekInput
      }
    ),
  "post-timesheet": (handles, input) =>
    invokePosting(handles, "post-timesheet", input, projects.postTimesheet, {
      as: postingPermissions["post-timesheet"],
      schema: postTimesheetInput
    })
};

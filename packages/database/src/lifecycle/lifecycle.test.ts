// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import * as lifecycle from ".";
import { Constants } from "../constants";
import { paymentRequestTransitions } from "../payment-request-lifecycle";
import type { Database } from "../types";
import type { Machine } from "./machine";

type Tables = Database["public"]["Tables"];
type Enums = Database["public"]["Enums"];

/** The enum a column's values come from; never for a column that is not an enum. */
type EnumOf<V> = {
  [E in keyof Enums]: [V] extends [Enums[E]]
    ? [Enums[E]] extends [V]
      ? E
      : never
    : never;
}[keyof Enums];

/**
 * The rule of the `status-write-guarded` check
 * (`ci/checks/src/sources/lifecycle-columns.ts`): an enum column named
 * `status` or `…Status`, on a table not named `…History`, less these enums.
 * Keep the two lists the same.
 */
type NotLifecycleEnum =
  | "flsaStatus"
  | "itemRevisionStatus"
  | "accountingPeriodStatus"
  | "gaugeStatus"
  | "inspectionStatus"
  | "gaugeCalibrationStatus"
  | "modelProcessingStatus"
  | "documentExtractionStatus"
  | "planningRunStatus";

/**
 * Append-only logs not named `…History` (`LOG_TABLES` of the same check):
 * a row keeps a record's status as it was. Keep the two lists the same.
 */
type LogTable = "planningRunActionChange";

type ColumnEnum<
  T extends keyof Tables,
  K extends keyof Tables[T]["Row"]
> = EnumOf<NonNullable<Tables[T]["Row"][K]>>;

type LifecycleColumn = {
  [T in keyof Tables & string]: T extends `${string}History` | LogTable
    ? never
    : {
        [K in keyof Tables[T]["Row"] & string]: K extends
          | "status"
          | `${string}Status`
          ? [Exclude<ColumnEnum<T, K>, NotLifecycleEnum>] extends [never]
            ? never
            : `${T}.${K}`
          : never;
      }[keyof Tables[T]["Row"] & string];
}[keyof Tables & string];

/** Lifecycles in columns the check does not name `status`. */
type OtherColumn =
  | "projectPeg.state"
  | "workCenterDevice.currentState"
  | "machineStateChange.state";

/** A column's machine, over the column's own values, and its enum's name. */
type Entry<C extends string> = C extends `${infer T}.${infer K}`
  ? T extends keyof Tables
    ? K extends keyof Tables[T]["Row"]
      ? readonly [
          Machine<Extract<NonNullable<Tables[T]["Row"][K]>, string>>,
          ColumnEnum<T, K>
        ]
      : never
    : never
  : never;

/**
 * Every lifecycle column, its machine and its enum. The `satisfies` is the
 * proof: the `@carbon/database` typecheck fails when a lifecycle column has no
 * entry here, or when a machine's states are not its column's type.
 */
const columns = {
  "accountingPeriod.closeStatus": [
    lifecycle.accountingPeriodCloseStatus,
    "periodCloseStatus"
  ],
  "accountingSyncOperation.status": [
    lifecycle.accountingSyncOperationStatus,
    "syncOperationStatus"
  ],
  "approvalRequest.status": [lifecycle.approvalRequestStatus, "approvalStatus"],
  "assemblyInstruction.status": [
    lifecycle.assemblyInstructionStatus,
    "assemblyInstructionStatus"
  ],
  "assemblyInstructionStep.status": [
    lifecycle.assemblyInstructionStepStatus,
    "assemblyStepStatus"
  ],
  "bankReconciliation.status": [
    lifecycle.bankReconciliationStatus,
    "bankReconciliationStatus"
  ],
  "bankStatementLine.matchStatus": [
    lifecycle.bankStatementLineMatchStatus,
    "bankStatementLineStatus"
  ],
  "changeOrder.status": [lifecycle.changeOrderStatus, "changeOrderStatus"],
  "changeOrderActionTask.status": [
    lifecycle.changeOrderActionTaskStatus,
    "changeOrderTaskStatus"
  ],
  "charge.status": [lifecycle.chargeStatus, "chargeStatus"],
  "contractFinancingRequest.status": [
    lifecycle.contractFinancingRequestStatus,
    "contractFinancingRequestStatus"
  ],
  "customerAsset.status": [
    lifecycle.customerAssetStatus,
    "customerAssetStatus"
  ],
  "customerContract.status": [
    lifecycle.customerContractStatus,
    "customerContractStatus"
  ],
  "customerContractInvoice.status": [
    lifecycle.customerContractInvoiceStatus,
    "contractInvoiceStatus"
  ],
  "customerContractRevenue.status": [
    lifecycle.customerContractRevenueStatus,
    "contractRevenueStatus"
  ],
  "fixedAsset.status": [lifecycle.fixedAssetStatus, "fixedAssetStatus"],
  "forceDeleteRequest.status": [
    lifecycle.forceDeleteRequestStatus,
    "purchaseOrderForceDeleteStatus"
  ],
  "implementationHub.status": [
    lifecycle.implementationHubStatus,
    "implementationStatus"
  ],
  "inspection.status": [lifecycle.inspectionStatus, "inspectionStatusType"],
  "inspectionDocument.status": [
    lifecycle.inspectionDocumentStatus,
    "inspectionDocumentStatus"
  ],
  "inspectionMeasurement.status": [
    lifecycle.inspectionMeasurementStatus,
    "inspectionSampleStatusType"
  ],
  "inspectionSample.status": [
    lifecycle.inspectionSampleStatus,
    "inspectionSampleStatusType"
  ],
  "inspectionTrackedEntity.previousStatus": [
    lifecycle.inspectionTrackedEntityPreviousStatus,
    "trackedEntityStatus"
  ],
  "inventoryCount.status": [
    lifecycle.inventoryCountStatus,
    "inventoryCountStatus"
  ],
  "itemLedger.trackedEntityStatus": [
    lifecycle.itemLedgerTrackedEntityStatus,
    "trackedEntityStatus"
  ],
  "job.status": [lifecycle.jobStatus, "jobStatus"],
  "jobOperation.status": [lifecycle.jobOperationStatus, "jobOperationStatus"],
  "jobOperationBatch.status": [
    lifecycle.jobOperationBatchStatus,
    "jobOperationBatchStatus"
  ],
  "journal.status": [lifecycle.journalStatus, "journalEntryStatus"],
  "lease.status": [lifecycle.leaseStatus, "leaseStatus"],
  "leaseLine.status": [lifecycle.leaseLineStatus, "leaseLineStatus"],
  "leasePayment.status": [lifecycle.leasePaymentStatus, "leasePaymentStatus"],
  "machineStateChange.state": [
    lifecycle.machineStateChangeState,
    "machineState"
  ],
  "maintenanceDispatch.status": [
    lifecycle.maintenanceDispatchStatus,
    "maintenanceDispatchStatus"
  ],
  "makeMethod.status": [lifecycle.makeMethodStatus, "makeMethodStatus"],
  "materialRequest.status": [
    lifecycle.materialRequestStatus,
    "materialRequestStatus"
  ],
  "memo.status": [lifecycle.memoStatus, "memoStatus"],
  "nonConformance.status": [
    lifecycle.nonConformanceStatus,
    "nonConformanceStatus"
  ],
  "nonConformanceActionTask.status": [
    lifecycle.nonConformanceActionTaskStatus,
    "nonConformanceTaskStatus"
  ],
  "nonConformanceApprovalTask.status": [
    lifecycle.nonConformanceApprovalTaskStatus,
    "nonConformanceTaskStatus"
  ],
  "nonConformanceReviewer.status": [
    lifecycle.nonConformanceReviewerStatus,
    "nonConformanceTaskStatus"
  ],
  "payment.status": [lifecycle.paymentStatus, "paymentStatus"],
  "paymentRequest.status": [
    lifecycle.paymentRequestStatus,
    "paymentRequestStatus"
  ],
  "pickingList.status": [lifecycle.pickingListStatus, "pickingListStatus"],
  "pickingListLine.status": [
    lifecycle.pickingListLineStatus,
    "pickingListLineStatus"
  ],
  "plannedOrder.status": [lifecycle.plannedOrderStatus, "plannedOrderStatus"],
  "planningAction.status": [
    lifecycle.planningActionStatus,
    "planningActionStatus"
  ],
  "procedure.status": [lifecycle.procedureStatus, "procedureStatus"],
  "productionRecord.status": [
    lifecycle.productionRecordStatus,
    "productionRecordStatus"
  ],
  "project.status": [lifecycle.projectStatus, "projectStatus"],
  "projectBillableItem.status": [
    lifecycle.projectBillableItemStatus,
    "projectBillableItemStatus"
  ],
  "projectBorrow.status": [
    lifecycle.projectBorrowStatus,
    "projectBorrowStatus"
  ],
  "projectChangeRequest.status": [
    lifecycle.projectChangeRequestStatus,
    "projectChangeRequestStatus"
  ],
  "projectPeg.state": [lifecycle.projectPegState, "projectPegState"],
  "projectStockTransfer.status": [
    lifecycle.projectStockTransferStatus,
    "projectStockTransferStatus"
  ],
  "purchaseInvoice.status": [
    lifecycle.purchaseInvoiceStatus,
    "purchaseInvoiceStatus"
  ],
  "purchaseOrder.status": [
    lifecycle.purchaseOrderStatus,
    "purchaseOrderStatus"
  ],
  "purchaseOrderForceDeleteRequest.purchaseOrderStatus": [
    lifecycle.purchaseOrderForceDeleteRequestPurchaseOrderStatus,
    "purchaseOrderStatus"
  ],
  "purchaseOrderForceDeleteRequest.status": [
    lifecycle.purchaseOrderForceDeleteRequestStatus,
    "purchaseOrderForceDeleteStatus"
  ],
  "purchaseRequisition.status": [
    lifecycle.purchaseRequisitionStatus,
    "purchaseRequisitionStatus"
  ],
  "purchaseReturnOrder.status": [
    lifecycle.purchaseReturnOrderStatus,
    "purchaseReturnOrderStatus"
  ],
  "purchasingRfq.status": [
    lifecycle.purchasingRfqStatus,
    "purchasingRfqStatus"
  ],
  "qualityDocument.status": [
    lifecycle.qualityDocumentStatus,
    "qualityDocumentStatus"
  ],
  "quote.status": [lifecycle.quoteStatus, "quoteStatus"],
  "quoteLine.status": [lifecycle.quoteLineStatus, "quoteLineStatus"],
  "receipt.inspectionStatus": [
    lifecycle.receiptInspectionStatus,
    "receiptInspectionStatus"
  ],
  "receipt.status": [lifecycle.receiptStatus, "receiptStatus"],
  "reimbursement.status": [
    lifecycle.reimbursementStatus,
    "reimbursementStatus"
  ],
  "rentalAgreement.status": [
    lifecycle.rentalAgreementStatus,
    "rentalAgreementStatus"
  ],
  "rentalAgreementLine.status": [
    lifecycle.rentalAgreementLineStatus,
    "rentalAgreementLineStatus"
  ],
  "rentalBillingPeriod.status": [
    lifecycle.rentalBillingPeriodStatus,
    "rentalBillingPeriodStatus"
  ],
  "revenueRecognitionSchedule.status": [
    lifecycle.revenueRecognitionScheduleStatus,
    "revenueScheduleStatus"
  ],
  "riskRegister.status": [lifecycle.riskRegisterStatus, "riskStatus"],
  "salesInvoice.status": [lifecycle.salesInvoiceStatus, "salesInvoiceStatus"],
  "salesOrder.status": [lifecycle.salesOrderStatus, "salesOrderStatus"],
  "salesOrderLine.deliveryDateStatus": [
    lifecycle.salesOrderLineDeliveryDateStatus,
    "deliveryDateStatus"
  ],
  "salesOrderLine.status": [
    lifecycle.salesOrderLineStatus,
    "salesOrderLineStatus"
  ],
  "salesReturnOrder.status": [
    lifecycle.salesReturnOrderStatus,
    "salesReturnOrderStatus"
  ],
  "salesRfq.status": [lifecycle.salesRfqStatus, "salesRfqStatus"],
  "serviceJob.estimateStatus": [
    lifecycle.serviceJobEstimateStatus,
    "serviceEstimateStatus"
  ],
  "serviceJob.status": [lifecycle.serviceJobStatus, "serviceJobStatus"],
  "shipment.status": [lifecycle.shipmentStatus, "shipmentStatus"],
  "ssoDomain.status": [lifecycle.ssoDomainStatus, "ssoDomainStatus"],
  "stockTransfer.status": [
    lifecycle.stockTransferStatus,
    "stockTransferStatus"
  ],
  "supplier.supplierStatus": [
    lifecycle.supplierSupplierStatus,
    "supplierStatusType"
  ],
  "supplierQuote.status": [
    lifecycle.supplierQuoteStatus,
    "supplierQuoteStatus"
  ],
  "timesheetEntry.status": [
    lifecycle.timesheetEntryStatus,
    "timesheetEntryStatus"
  ],
  "trackedEntity.status": [
    lifecycle.trackedEntityStatus,
    "trackedEntityStatus"
  ],
  "training.status": [lifecycle.trainingStatus, "trainingStatus"],
  "warehouseTransfer.status": [
    lifecycle.warehouseTransferStatus,
    "warehouseTransferStatus"
  ],
  "workCenterDevice.currentState": [
    lifecycle.workCenterDeviceCurrentState,
    "machineState"
  ]
} as const satisfies { [C in LifecycleColumn | OtherColumn]: Entry<C> };

const entries = Object.entries(columns);
const enums: Record<string, readonly string[]> = Constants.public.Enums;

describe("lifecycle machines", () => {
  it("every machine the package exports is listed for its column", () => {
    const exported = Object.values(lifecycle).filter(
      (value) => typeof value === "object" && value !== null && "moves" in value
    );
    expect(exported.length).toBe(entries.length);
    expect(
      entries.map(([column, [machine]]) => [
        column,
        `${machine.table}.${machine.column}`
      ])
    ).toEqual(entries.map(([column]) => [column, column]));
  });

  it("each machine is exported as <table><Column>, the name status-write-through-machine looks for", () => {
    const misnamed = Object.entries(lifecycle).flatMap(([name, value]) => {
      if (typeof value !== "object" || value === null || !("moves" in value)) {
        return [];
      }
      const { table, column } = value;
      const expected = `${table}${column.charAt(0).toUpperCase()}${column.slice(1)}`;
      return name === expected ? [] : [`${name} should be ${expected}`];
    });
    expect(misnamed).toEqual([]);
  });

  describe.each(entries)("%s", (_, [machine, enumName]) => {
    it("states are its enum's values, every one, in the enum's order", () => {
      expect(machine.states).toEqual(enums[enumName]);
    });

    it("an insert has a state to start in", () => {
      expect(machine.initial.length).toBeGreaterThan(0);
    });
  });
});

describe("action tables", () => {
  it("a payment request action is a move its machine allows", () => {
    const machine = lifecycle.paymentRequestStatus;
    const refused = machine.states.flatMap((from) =>
      paymentRequestTransitions[from]
        .filter((to) => !machine.can(from, to))
        .map((to) => `${from} → ${to}`)
    );
    expect(refused).toEqual([]);
  });
});

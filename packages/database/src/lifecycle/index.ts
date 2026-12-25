// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Every lifecycle column's machine, one file per table beside this one. Import
 * a machine from here: `import { salesOrderStatus } from "@carbon/database/lifecycle"`.
 */
export {
  defineMachine,
  type Machine,
  type MachineSpec,
  MoveRefusedError
} from "./machine";

export { accountingPeriodCloseStatus } from "./accountingPeriod";
export { accountingSyncOperationStatus } from "./accountingSyncOperation";
export { approvalRequestStatus } from "./approvalRequest";
export { assemblyInstructionStatus } from "./assemblyInstruction";
export { assemblyInstructionStepStatus } from "./assemblyInstructionStep";
export { bankReconciliationStatus } from "./bankReconciliation";
export { bankStatementLineMatchStatus } from "./bankStatementLine";
export { changeOrderStatus } from "./changeOrder";
export { changeOrderActionTaskStatus } from "./changeOrderActionTask";
export { chargeStatus } from "./charge";
export { contractFinancingRequestStatus } from "./contractFinancingRequest";
export { customerAssetStatus } from "./customerAsset";
export { customerContractStatus } from "./customerContract";
export { customerContractInvoiceStatus } from "./customerContractInvoice";
export { customerContractRevenueStatus } from "./customerContractRevenue";
export { fixedAssetStatus } from "./fixedAsset";
export { forceDeleteRequestStatus } from "./forceDeleteRequest";
export { implementationHubStatus } from "./implementationHub";
export { inspectionStatus } from "./inspection";
export { inspectionDocumentStatus } from "./inspectionDocument";
export { inspectionMeasurementStatus } from "./inspectionMeasurement";
export { inspectionSampleStatus } from "./inspectionSample";
export { inspectionTrackedEntityPreviousStatus } from "./inspectionTrackedEntity";
export { inventoryCountStatus } from "./inventoryCount";
export { itemLedgerTrackedEntityStatus } from "./itemLedger";
export { jobStatus } from "./job";
export { jobOperationStatus } from "./jobOperation";
export { jobOperationBatchStatus } from "./jobOperationBatch";
export { journalStatus } from "./journal";
export { leaseStatus } from "./lease";
export { leaseLineStatus } from "./leaseLine";
export { leasePaymentStatus } from "./leasePayment";
export { machineStateChangeState } from "./machineStateChange";
export { maintenanceDispatchStatus } from "./maintenanceDispatch";
export { makeMethodStatus } from "./makeMethod";
export { materialRequestStatus } from "./materialRequest";
export { memoStatus } from "./memo";
export { nonConformanceStatus } from "./nonConformance";
export { nonConformanceActionTaskStatus } from "./nonConformanceActionTask";
export { nonConformanceApprovalTaskStatus } from "./nonConformanceApprovalTask";
export { nonConformanceReviewerStatus } from "./nonConformanceReviewer";
export { paymentStatus } from "./payment";
export { paymentRequestStatus } from "./paymentRequest";
export { pickingListStatus } from "./pickingList";
export { pickingListLineStatus } from "./pickingListLine";
export { plannedOrderStatus } from "./plannedOrder";
export { planningActionStatus } from "./planningAction";
export { procedureStatus } from "./procedure";
export { productionRecordStatus } from "./productionRecord";
export { projectStatus } from "./project";
export { projectBillableItemStatus } from "./projectBillableItem";
export { projectBorrowStatus } from "./projectBorrow";
export { projectChangeRequestStatus } from "./projectChangeRequest";
export { projectPegState } from "./projectPeg";
export { projectStockTransferStatus } from "./projectStockTransfer";
export { purchaseInvoiceStatus } from "./purchaseInvoice";
export { purchaseOrderStatus } from "./purchaseOrder";
export {
  purchaseOrderForceDeleteRequestPurchaseOrderStatus,
  purchaseOrderForceDeleteRequestStatus
} from "./purchaseOrderForceDeleteRequest";
export { purchaseRequisitionStatus } from "./purchaseRequisition";
export { purchaseReturnOrderStatus } from "./purchaseReturnOrder";
export { purchasingRfqStatus } from "./purchasingRfq";
export { qualityDocumentStatus } from "./qualityDocument";
export { quoteStatus } from "./quote";
export { quoteLineStatus } from "./quoteLine";
export { receiptStatus, receiptInspectionStatus } from "./receipt";
export { reimbursementStatus } from "./reimbursement";
export { rentalAgreementStatus } from "./rentalAgreement";
export { rentalAgreementLineStatus } from "./rentalAgreementLine";
export { rentalBillingPeriodStatus } from "./rentalBillingPeriod";
export { revenueRecognitionScheduleStatus } from "./revenueRecognitionSchedule";
export { riskRegisterStatus } from "./riskRegister";
export { salesInvoiceStatus } from "./salesInvoice";
export { salesOrderStatus } from "./salesOrder";
export {
  salesOrderLineStatus,
  salesOrderLineDeliveryDateStatus
} from "./salesOrderLine";
export { salesReturnOrderStatus } from "./salesReturnOrder";
export { salesRfqStatus } from "./salesRfq";
export { serviceJobStatus, serviceJobEstimateStatus } from "./serviceJob";
export { shipmentStatus } from "./shipment";
export { ssoDomainStatus } from "./ssoDomain";
export { stockTransferStatus } from "./stockTransfer";
export { supplierSupplierStatus } from "./supplier";
export { supplierQuoteStatus } from "./supplierQuote";
export { timesheetEntryStatus } from "./timesheetEntry";
export { trackedEntityStatus } from "./trackedEntity";
export { trainingStatus } from "./training";
export { warehouseTransferStatus } from "./warehouseTransfer";
export { workCenterDeviceCurrentState } from "./workCenterDevice";

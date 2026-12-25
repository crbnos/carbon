// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "../types";

type Table = keyof Database["public"]["Tables"];

/**
 * What runs when a table's rows change.
 *
 * - `before` / `after`: interceptors, run for each row inside the writing
 *   transaction, in this order (`handlers/<name>.sql`).
 * - `events`: every change is queued for the event system (audit log, search
 *   index, webhooks, workflows, embeddings).
 * - `statement`: handlers run once per statement, e.g. the realtime broadcasts
 *   (`functions/broadcast_*.sql`) and the change log (`functions/log_*.sql`).
 */
export type Attachment = {
  readonly before?: readonly string[];
  readonly after?: readonly string[];
  readonly events?: boolean;
  readonly statement?: readonly string[];
};

export type Attachments = { readonly [T in Table]?: Attachment };

/**
 * The event triggers of every table, and the only place they are declared.
 * `authz sync` makes a database match it; `authz migration` ships a change to
 * production. A migration never calls `attach_event_trigger`,
 * `attach_statement_handler` or `set_event_triggers`: each of those replaces a
 * table's whole list, so a call that forgot one function silently detached it.
 */
export const attachments = {
  ability: { statement: ["broadcast_reference_changes"] },
  address: { before: ["sync_address_to_parent"], events: true },
  approvalRule: { events: true },
  assemblyPlanJob: { statement: ["broadcast_table_changes"] },
  bankAccount: { events: true },
  bankMatchingRule: { events: true },
  bankReconciliation: {
    after: ["sync_advance_document_sequence"],
    events: true
  },
  bankStatement: { events: true },
  changeOrder: {
    events: true,
    after: ["sync_advance_document_sequence"],
    statement: ["broadcast_table_changes"]
  },
  changeOrderActionTask: { events: true },
  changeOrderAffectedItem: { events: true },
  changeOrderSupersession: { events: true },
  charge: { events: true },
  company: { after: ["sync_insert_company_related_records"] },
  companyIntegration: { before: ["sync_verify_integration"], events: true },
  contact: { before: ["sync_contact_to_parent"], events: true },
  customField: { statement: ["broadcast_table_changes"] },
  customer: {
    before: ["check_row_identity_change", "sync_update_customer_type_group"],
    after: [
      "sync_create_customer_entries",
      "sync_create_customer_org_group",
      "sync_advance_document_sequence"
    ],
    events: true,
    statement: ["broadcast_table_changes", "log_table_changes"]
  },
  customerAccount: {
    after: ["sync_add_customer_account_to_group"],
    events: true
  },
  customerContact: {
    after: ["sync_delete_unlinked_contact"],
    statement: ["broadcast_reference_changes"]
  },
  customerContract: { after: ["sync_advance_document_sequence"] },
  customerItemPriceOverride: { events: true },
  customerItemPriceOverrideBreak: { events: true },
  customerLocation: { statement: ["broadcast_reference_changes"] },
  customerPartToItem: { events: true },
  customerPayment: { events: true },
  customerShipping: { events: true },
  customerTax: { events: true },
  customerType: {
    before: [
      "check_row_identity_change",
      "sync_update_customer_type_group_name"
    ],
    after: ["sync_create_customer_type_group"],
    events: true,
    statement: ["broadcast_reference_changes"]
  },
  depreciationRun: { after: ["sync_advance_document_sequence"], events: true },
  depreciationRunLine: { events: true },
  document: {
    before: ["sync_edit_document_transaction"],
    after: ["sync_upload_document_transaction"],
    events: true
  },
  documentExtraction: { statement: ["broadcast_table_changes"] },
  documentTemplate: { statement: ["broadcast_table_changes"] },
  employee: {
    before: [
      "check_employee_type_change",
      "sync_update_employee_type_membership"
    ],
    after: ["sync_add_employee_to_type_group"],
    events: true,
    statement: ["broadcast_table_changes", "log_table_changes"]
  },
  employeeJob: { events: true },
  employeeType: {
    before: [
      "check_employee_type_system_type",
      "sync_update_employee_type_group"
    ],
    after: ["sync_create_employee_type_group"],
    events: true
  },
  fixedAsset: { after: ["sync_advance_document_sequence"], events: true },
  gauge: { after: ["sync_advance_document_sequence"], events: true },
  gaugeCalibrationRecord: { events: true },
  group: { before: ["check_group_system_flags"] },
  implementationCheckState: { statement: ["broadcast_table_changes"] },
  implementationFieldValue: { statement: ["broadcast_table_changes"] },
  implementationHub: { statement: ["broadcast_table_changes"] },
  implementationRow: { statement: ["broadcast_table_changes"] },
  inspection: {
    before: ["check_inspection_lot_release"],
    after: ["sync_receipt_inspection_status"],
    statement: ["broadcast_table_changes"]
  },
  inspectionSample: { statement: ["broadcast_table_changes"] },
  inventoryCount: {
    after: ["sync_advance_document_sequence"],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  inventoryCountLine: { events: true, statement: ["broadcast_table_changes"] },
  invite: { events: true },
  invoiceSettlement: {
    before: ["prevent_invalid_deposit_refund"],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  itarCertification: { events: true },
  item: {
    before: ["check_item_inspection_hold"],
    after: [
      "sync_create_item_related_records",
      "sync_create_make_method_related_records",
      "sync_propagate_item_readable_id_to_tracked_entity"
    ],
    events: true,
    statement: [
      "broadcast_table_changes",
      "log_table_changes",
      "queue_pmi_inspection_plans",
      "sync_item_tracking_type_change"
    ]
  },
  itemCost: { events: true },
  itemLedger: {
    statement: [
      "apply_item_stock_quantities",
      "broadcast_table_changes",
      "check_inspection_hold",
      "queue_kanban_level_checks"
    ]
  },
  itemPlanning: { events: true },
  itemPostingGroup: {
    events: true,
    statement: ["broadcast_reference_changes"]
  },
  itemReplenishment: { events: true },
  itemShelfLife: { events: true },
  itemStockQuantities: { statement: ["broadcast_table_changes"] },
  itemSupersession: {
    statement: ["broadcast_table_changes", "log_table_changes"]
  },
  itemUnitSalePrice: { events: true },
  job: {
    before: ["sync_job_complete_or_canceled"],
    after: [
      "sync_insert_job_make_method",
      "sync_job_recompute_service_line",
      "sync_advance_document_sequence",
      "sync_job_pause_history"
    ],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  jobMakeMethod: {
    before: [
      "sync_update_tracked_entity_on_job_make_method",
      "sync_delete_tracked_entity_on_job_make_method"
    ],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  jobMaterial: {
    before: [
      "sync_check_job_material_self_reference",
      "sync_update_job_material_make_method_item_id"
    ],
    after: ["sync_insert_job_material_make_method"],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  jobOperation: {
    before: ["prevent_direct_scrap_write", "sync_finish_job_operation"],
    after: [
      "set_shelf_life_on_operation_done",
      "set_shelf_life_on_operation_started",
      "sync_unload_work_center_operation"
    ],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  // The shop floor's next-job gate: un-releasing a batch moves the queue on.
  jobOperationBatch: { statement: ["broadcast_table_changes"] },
  jobOperationDependency: {
    after: ["sync_set_initial_dependency_status"],
    events: true
  },
  jobOperationNote: { statement: ["broadcast_table_changes"] },
  jobOperationStep: { statement: ["broadcast_table_changes"] },
  jobOperationStepRecord: { statement: ["broadcast_table_changes"] },
  kanban: {
    after: ["sync_advance_document_sequence", "sync_kanban_level_check"]
  },
  journal: {
    after: ["sync_advance_document_sequence"],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  journalLine: { events: true },
  lease: { after: ["sync_advance_document_sequence"], events: true },
  location: {
    before: ["check_location_goods_in_storage_units"],
    after: ["sync_create_location_related_records"],
    events: true,
    statement: ["broadcast_reference_changes"]
  },
  maintenanceDispatch: {
    after: [
      "sync_on_maintenance_dispatch_complete",
      "sync_advance_document_sequence"
    ],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  maintenanceDispatchComment: { events: true },
  maintenanceDispatchEvent: { events: true },
  maintenanceSchedule: { events: true },
  maintenanceScheduleItem: { events: true },
  makeMethod: { events: true },
  material: { statement: ["broadcast_table_changes"] },
  materialForm: { statement: ["broadcast_table_changes"] },
  materialRequest: { events: true, statement: ["broadcast_table_changes"] },
  materialSubstance: { statement: ["broadcast_table_changes"] },
  materialType: { statement: ["broadcast_reference_changes"] },
  membership: { before: ["check_membership_system_group"] },
  memo: { after: ["sync_advance_document_sequence"], events: true },
  methodMaterial: {
    before: ["sync_check_method_material_self_reference"],
    events: true
  },
  methodOperation: { events: true },
  modelUpload: {
    events: true,
    statement: [
      "broadcast_table_changes",
      "log_table_changes",
      "queue_model_pipeline"
    ]
  },
  nonConformance: {
    before: ["check_nonconformance_inspection_release"],
    after: ["sync_advance_document_sequence", "sync_receipt_inspection_status"],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  nonConformanceActionTask: {
    events: true,
    statement: ["broadcast_table_changes"]
  },
  nonConformanceApprovalTask: { events: true },
  nonConformanceItem: { events: true, statement: ["broadcast_table_changes"] },
  nonConformanceInspection: {
    before: ["check_nonconformance_inspection_link"],
    after: ["sync_receipt_inspection_status"]
  },
  nonConformanceRequiredAction: {
    before: ["sync_protect_system_required_actions"],
    events: true
  },
  nonConformanceSupplier: {
    after: ["sync_create_nc_external_link"],
    events: true
  },
  nonConformanceType: { statement: ["broadcast_reference_changes"] },
  notification: { statement: ["broadcast_user_changes"] },
  part: { statement: ["broadcast_table_changes"] },
  payment: {
    before: ["prevent_invalid_deposit_refund"],
    after: ["sync_advance_document_sequence"],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  paymentTerm: { statement: ["broadcast_reference_changes"] },
  pickingList: {
    after: ["sync_advance_document_sequence"],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  pickingListLine: { events: true, statement: ["broadcast_table_changes"] },
  printJob: { statement: ["broadcast_table_changes"] },
  procedure: {
    before: ["sync_archive_other_procedures"],
    events: true,
    statement: ["broadcast_reference_changes"]
  },
  process: { statement: ["broadcast_reference_changes"] },
  productionEvent: {
    before: ["sync_set_job_operation_in_progress"],
    after: ["sync_load_work_center_operation"],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  productionQuantity: {
    before: [
      "prevent_direct_scrap_write",
      "sync_update_job_operation_quantities"
    ],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  productionRecord: { before: ["check_production_record_lock"] },
  // The audit log's "Billable Item" entity: billing review (hold, release,
  // write off, edit price) reaches it only through these event triggers.
  projectBillableItem: { events: true },
  // The Linear and Jira issue sync pushes linked elements (ISSUE_SYNC).
  projectElement: { events: true },
  purchaseInvoice: {
    before: ["prevent_posted_purchase_invoice_deletion"],
    after: ["sync_advance_document_sequence"],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  purchaseInvoiceLine: {
    after: ["sync_purchase_invoice_line_price_change"],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  purchaseOrder: {
    before: ["prevent_prepaid_purchase_order_deletion"],
    after: ["sync_advance_document_sequence"],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  purchaseOrderDelivery: { events: true },
  purchaseOrderLine: { events: true, statement: ["broadcast_table_changes"] },
  purchaseOrderPayment: { events: true },
  purchaseReturnOrder: {
    after: ["sync_advance_document_sequence"],
    statement: ["broadcast_table_changes"]
  },
  purchaseReturnOrderLine: { statement: ["broadcast_table_changes"] },
  purchasingRfq: {
    after: ["sync_advance_document_sequence"],
    statement: ["broadcast_table_changes"]
  },
  purchasingRfqLine: { statement: ["broadcast_table_changes"] },
  qualityDocument: {
    before: ["sync_archive_other_quality_documents"],
    events: true,
    statement: ["broadcast_reference_changes"]
  },
  quote: {
    before: ["sync_update_quote_exchange_rate"],
    after: ["sync_advance_document_sequence"],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  quoteLine: {
    before: ["sync_update_quote_line_make_method_item_id"],
    after: ["sync_insert_quote_line_make_method"],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  quoteLinePrice: { statement: ["broadcast_table_changes"] },
  quoteMakeMethod: { statement: ["broadcast_table_changes"] },
  quoteMaterial: {
    before: ["sync_update_quote_material_make_method_item_id"],
    after: ["sync_insert_quote_material_make_method"],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  quoteOperation: { statement: ["broadcast_table_changes"] },
  receipt: {
    after: ["sync_advance_document_sequence"],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  receiptLine: { events: true, statement: ["broadcast_table_changes"] },
  reimbursement: { events: true },
  reimbursementLine: { events: true },
  rentalAgreement: { after: ["sync_advance_document_sequence"] },
  revenueRecognitionRun: { events: true },
  revenueRecognitionRunLine: { events: true },
  salesInvoice: {
    before: ["prevent_posted_sales_invoice_deletion"],
    after: ["sync_advance_document_sequence"],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  salesInvoiceLine: { events: true, statement: ["broadcast_table_changes"] },
  salesInvoiceShipment: {
    events: true,
    statement: ["broadcast_table_changes"]
  },
  salesOrder: {
    before: ["sync_update_sales_order_exchange_rate"],
    after: ["sync_advance_document_sequence"],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  salesOrderLine: { events: true, statement: ["broadcast_table_changes"] },
  salesOrderPayment: { events: true },
  salesOrderShipment: { events: true },
  salesReturnOrder: {
    after: ["sync_advance_document_sequence"],
    statement: ["broadcast_table_changes"]
  },
  salesReturnOrderLine: { statement: ["broadcast_table_changes"] },
  salesRfq: {
    after: ["sync_advance_document_sequence"],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  salesRfqLine: { statement: ["broadcast_table_changes"] },
  serviceJob: {
    after: ["sync_advance_document_sequence"],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  serviceJobAssignment: { events: true },
  serviceJobEstimateLine: { events: true },
  serviceJobItem: { events: true },
  serviceJobTime: { events: true },
  shipment: {
    after: ["sync_advance_document_sequence"],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  shipmentLine: { events: true, statement: ["broadcast_table_changes"] },
  shippingMethod: { statement: ["broadcast_reference_changes"] },
  stockTransfer: {
    after: ["sync_advance_document_sequence", "sync_receipt_inspection_status"],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  stockTransferLine: {
    after: ["sync_update_stock_transfer_status"],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  storageType: { after: ["sync_storage_type_nettable"] },
  storageUnit: {
    before: [
      "storage_unit_enforce_same_location",
      "storage_unit_block_location_change_with_children",
      "storage_unit_enforce_no_cycle",
      "storage_unit_release_non_nettable_stock",
      "check_goods_in_storage_unit"
    ],
    after: ["sync_storage_unit_nettable"],
    events: true,
    statement: ["broadcast_reference_changes"]
  },
  supplier: {
    before: ["check_row_identity_change", "sync_update_supplier_type_group"],
    after: [
      "sync_create_supplier_entries",
      "sync_create_supplier_org_group",
      "sync_advance_document_sequence"
    ],
    events: true,
    statement: ["broadcast_table_changes", "log_table_changes"]
  },
  supplierAccount: {
    after: ["sync_add_supplier_account_to_group"],
    events: true
  },
  supplierContact: {
    after: ["sync_delete_unlinked_contact"],
    statement: ["broadcast_reference_changes"]
  },
  supplierLocation: { statement: ["broadcast_reference_changes"] },
  supplierPart: { events: true },
  supplierPayment: { events: true },
  supplierProcess: { statement: ["broadcast_reference_changes"] },
  supplierQuote: {
    after: ["sync_advance_document_sequence"],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  supplierQuoteLine: { events: true, statement: ["broadcast_table_changes"] },
  supplierShipping: { events: true },
  supplierTax: { events: true },
  supplierType: {
    before: [
      "check_row_identity_change",
      "sync_update_supplier_type_group_name"
    ],
    after: ["sync_create_supplier_type_group"],
    events: true,
    statement: ["broadcast_reference_changes"]
  },
  // Audited (audit.config.ts): the audit log reaches them only through
  // these event triggers.
  taxAuthority: { events: true, statement: ["broadcast_reference_changes"] },
  taxCode: { events: true, statement: ["broadcast_reference_changes"] },
  taxCodeComponent: {
    events: true,
    statement: ["broadcast_reference_changes"]
  },
  taxRegistration: {
    events: true,
    statement: ["broadcast_reference_changes"]
  },
  trackedActivity: { statement: ["broadcast_table_changes"] },
  trackedEntity: {
    before: ["check_tracked_entity_inspection_hold"],
    statement: ["broadcast_table_changes"]
  },
  unattributedMachineTime: { statement: ["broadcast_table_changes"] },
  unitOfMeasure: {
    before: ["unit_of_measure_enforce_unique_code"],
    statement: ["broadcast_reference_changes"]
  },
  user: {
    after: [
      "sync_create_user_identity_group",
      "sync_update_user_identity_group",
      "sync_delete_user_identity_group"
    ],
    statement: ["log_user_changes"]
  },
  userToCompany: { before: ["check_user_to_company_admin"] },
  warehouseTransfer: {
    after: ["sync_advance_document_sequence"],
    events: true,
    statement: ["broadcast_table_changes"]
  },
  warehouseTransferLine: {
    events: true,
    statement: ["broadcast_table_changes"]
  },
  webhook: { after: ["sync_webhook_subscription"], events: true },
  workCenter: { events: true, statement: ["broadcast_reference_changes"] },
  workCenterDevice: { statement: ["broadcast_table_changes"] },
  workCenterProcess: { events: true },
  workflow: { before: ["check_workflow_owner_change"] },
  workflowRun: { statement: ["broadcast_table_changes"] },
  workflowStepRun: { statement: ["broadcast_table_changes"] },
  workflowVersion: { before: ["check_workflow_version_lock"] }
} as const satisfies Attachments;

export type AttachedTable = keyof typeof attachments;

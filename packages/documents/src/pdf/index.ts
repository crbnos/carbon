// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getPurchaseOrderDisplayId } from "../utils/purchase-order";
import { getQuoteDisplayId } from "../utils/quote";
import type { BatchListMember } from "./BatchListPDF";
import { BatchListPDF } from "./BatchListPDF";
import {
  buildJobTravelerVars,
  type JobTravelerMaterial
} from "./blocks/jobTraveler";
import type { PurchaseOrderApproval } from "./blocks/purchaseOrder";
import { Footer } from "./components";
import type {
  ContractFinancingEventRow,
  ContractFinancingRow
} from "./ContractFinancingRequestPDF";
import ContractFinancingRequestPDF from "./ContractFinancingRequestPDF";
import { ensureFont, getSafeFontFamily, registerDocumentFonts } from "./fonts";
import { SAMPLE_ISSUE } from "./issue.samples";
import IssuePDF from "./IssuePDF";
import { SAMPLE_JOB_TRAVELER } from "./jobTraveler.samples";
import JobTravelerPDF, { JobTravelerPageContent } from "./JobTravelerPDF";
import KanbanLabelPDF from "./KanbanLabelPDF";
import PackingSlipPDF from "./PackingSlipPDF";
import PartialIdTagPDF, { withPartialIdTagQrCodes } from "./PartialIdTagPDF";
import PickLabelPDF, { getPickLabelPages } from "./PickLabelPDF";
import { DOCUMENT_PDFS } from "./preview-documents";
import ProductionRecordPDF from "./ProductionRecordPDF";
import ProductLabelPDF from "./ProductLabelPDF";
import type { ProjectReaderSection } from "./ProjectReaderPDF";
import ProjectReaderPDF from "./ProjectReaderPDF";
import PurchaseOrderPDF from "./PurchaseOrderPDF";
import { SAMPLE_PURCHASE_RETURN_ORDER } from "./purchaseReturnOrder.samples";
import PurchaseReturnOrderPDF from "./PurchaseReturnOrderPDF";
import PurchasingRfqPDF from "./PurchasingRfqPDF";
import QuotePDF from "./QuotePDF";
import {
  type SalesInvoiceEmailSummary,
  salesInvoiceEmailSummary
} from "./salesInvoiceEmailSummary";
import type { SalesInvoicePDFProps } from "./SalesInvoicePDF";
import SalesInvoicePDF from "./SalesInvoicePDF";
import { SAMPLE_SALES_ORDER } from "./salesOrder.samples";
import SalesOrderPDF from "./SalesOrderPDF";
import { SAMPLE_SALES_RETURN_ORDER } from "./salesReturnOrder.samples";
import SalesReturnOrderPDF from "./SalesReturnOrderPDF";
import { SAMPLE_SALES_INVOICE } from "./samples";
import type {
  ServiceJobEstimate,
  ServiceJobEstimateLine
} from "./ServiceJobEstimatePDF";
import ServiceJobEstimatePDF from "./ServiceJobEstimatePDF";
import StockTransferPDF from "./StockTransferPDF";
import StorageUnitLabelPDF from "./StorageUnitLabelPDF";
import { SAMPLE_TRACKING_LABEL } from "./trackingLabel.samples";

export { documentChrome } from "./blocks/documentChrome";
export type {
  ProductionRecordIdentification,
  ProductionRecordPrint,
  ProductionRecordPrintColumn,
  ProductionRecordPrintTable,
  ProductionRecordSignature,
  ProductionRecordSuperseded,
  ProductionRecordTableKey
} from "./blocks/productionRecord";
export type {
  BatchListMember,
  ContractFinancingEventRow,
  ContractFinancingRow,
  JobTravelerMaterial,
  ProjectReaderSection,
  PurchaseOrderApproval,
  SalesInvoiceEmailSummary,
  SalesInvoicePDFProps,
  ServiceJobEstimate,
  ServiceJobEstimateLine
};
export {
  BatchListPDF,
  buildJobTravelerVars,
  ContractFinancingRequestPDF,
  DOCUMENT_PDFS,
  ensureFont,
  Footer,
  getPickLabelPages,
  getPurchaseOrderDisplayId,
  getQuoteDisplayId,
  getSafeFontFamily,
  IssuePDF,
  JobTravelerPageContent,
  JobTravelerPDF,
  KanbanLabelPDF,
  PackingSlipPDF,
  PartialIdTagPDF,
  PickLabelPDF,
  ProductionRecordPDF,
  ProductLabelPDF,
  ProjectReaderPDF,
  PurchaseOrderPDF,
  PurchaseReturnOrderPDF,
  PurchasingRfqPDF,
  QuotePDF,
  registerDocumentFonts,
  SAMPLE_ISSUE,
  SAMPLE_JOB_TRAVELER,
  SAMPLE_PURCHASE_RETURN_ORDER,
  SAMPLE_SALES_INVOICE,
  SAMPLE_SALES_ORDER,
  SAMPLE_SALES_RETURN_ORDER,
  SAMPLE_TRACKING_LABEL,
  SalesInvoicePDF,
  salesInvoiceEmailSummary,
  SalesOrderPDF,
  SalesReturnOrderPDF,
  ServiceJobEstimatePDF,
  StockTransferPDF,
  StorageUnitLabelPDF,
  withPartialIdTagQrCodes
};

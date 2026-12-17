// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ComponentType } from "react";
import type { DocumentTemplateType } from "../template";
import { SAMPLE_CERTIFICATE_OF_CONFORMANCE } from "./certificateOfConformance.samples";
import CertificateOfConformancePDF from "./CertificateOfConformancePDF";
import { SAMPLE_ISSUE } from "./issue.samples";
import IssuePDF from "./IssuePDF";
import { SAMPLE_JOB_TRAVELER } from "./jobTraveler.samples";
import JobTravelerPDF from "./JobTravelerPDF";
import { SAMPLE_PACKING_SLIP } from "./packingSlip.samples";
import PackingSlipPDF from "./PackingSlipPDF";
import { SAMPLE_PRODUCTION_RECORD } from "./productionRecord.samples";
import ProductionRecordPDF from "./ProductionRecordPDF";
import ProductLabelPDF from "./ProductLabelPDF";
import { SAMPLE_PURCHASE_ORDER } from "./purchaseOrder.samples";
import PurchaseOrderPDF from "./PurchaseOrderPDF";
import { SAMPLE_PURCHASE_RETURN_ORDER } from "./purchaseReturnOrder.samples";
import PurchaseReturnOrderPDF from "./PurchaseReturnOrderPDF";
import { SAMPLE_PURCHASING_RFQ } from "./purchasingRfq.samples";
import PurchasingRfqPDF from "./PurchasingRfqPDF";
import { SAMPLE_QUOTE } from "./quote.samples";
import QuotePDF from "./QuotePDF";
import SalesInvoicePDF from "./SalesInvoicePDF";
import { SAMPLE_SALES_ORDER } from "./salesOrder.samples";
import SalesOrderPDF from "./SalesOrderPDF";
import { SAMPLE_SALES_RETURN_ORDER } from "./salesReturnOrder.samples";
import SalesReturnOrderPDF from "./SalesReturnOrderPDF";
import { SAMPLE_SALES_INVOICE } from "./samples";
import { SAMPLE_STOCK_TRANSFER } from "./stockTransfer.samples";
import StockTransferPDF from "./StockTransferPDF";
import { SAMPLE_TRACKING_LABEL } from "./trackingLabel.samples";

/**
 * Maps a document type to its PDF component + sample fixture, so the template
 * preview route can render any supported document generically. Adding a doc =
 * add an entry here (plus its enum / default template / registry).
 */
type PreviewEntry = { Component: ComponentType<any>; sample: any };

export const DOCUMENT_PDFS: Record<DocumentTemplateType, PreviewEntry> = {
  salesInvoice: { Component: SalesInvoicePDF, sample: SAMPLE_SALES_INVOICE },
  salesOrder: { Component: SalesOrderPDF, sample: SAMPLE_SALES_ORDER },
  salesReturnOrder: {
    Component: SalesReturnOrderPDF,
    sample: SAMPLE_SALES_RETURN_ORDER
  },
  purchaseOrder: {
    Component: PurchaseOrderPDF,
    sample: SAMPLE_PURCHASE_ORDER
  },
  purchaseReturnOrder: {
    Component: PurchaseReturnOrderPDF,
    sample: SAMPLE_PURCHASE_RETURN_ORDER
  },
  purchasingRfq: {
    Component: PurchasingRfqPDF,
    sample: SAMPLE_PURCHASING_RFQ
  },
  quote: { Component: QuotePDF, sample: SAMPLE_QUOTE },
  packingSlip: { Component: PackingSlipPDF, sample: SAMPLE_PACKING_SLIP },
  stockTransfer: {
    Component: StockTransferPDF,
    sample: SAMPLE_STOCK_TRANSFER
  },
  jobTraveler: {
    Component: JobTravelerPDF,
    sample: SAMPLE_JOB_TRAVELER
  },
  productionRecord: {
    Component: ProductionRecordPDF,
    sample: SAMPLE_PRODUCTION_RECORD
  },
  issue: { Component: IssuePDF, sample: SAMPLE_ISSUE },
  certificateOfConformance: {
    Component: CertificateOfConformancePDF,
    sample: SAMPLE_CERTIFICATE_OF_CONFORMANCE
  },
  trackingLabel: {
    Component: ProductLabelPDF,
    sample: SAMPLE_TRACKING_LABEL
  }
};

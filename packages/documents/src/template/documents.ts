// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// No runtime import of ./schema: schema.ts builds its type enum from this file.
import type { MergeField } from "./merge";
import type { DocumentBlock } from "./schema";
import { issueTexts } from "./texts/issue";
import { jobTravelerTexts } from "./texts/jobTraveler";
import { packingSlipTexts } from "./texts/packingSlip";
import { productionRecordTexts } from "./texts/productionRecord";
import { purchaseOrderTexts } from "./texts/purchaseOrder";
import { purchaseReturnOrderTexts } from "./texts/purchaseReturnOrder";
import { purchasingRfqTexts } from "./texts/purchasingRfq";
import { quoteTexts } from "./texts/quote";
import { salesInvoiceTexts } from "./texts/salesInvoice";
import { salesOrderTexts } from "./texts/salesOrder";
import { salesReturnOrderTexts } from "./texts/salesReturnOrder";
import { serviceJobEstimateTexts } from "./texts/serviceJobEstimate";
import { stockTransferTexts } from "./texts/stockTransfer";
import { trackingLabelTexts } from "./texts/trackingLabel";
import type { DocumentTextCatalog } from "./texts/types";

/** A value a document may change. */
const value = <T extends string>(token: T, label: string, group: string) =>
  ({ token, label, group }) as const;
/** A figure: `MergeField.amount`. */
const figure = <T extends string>(token: T, label: string, group: string) =>
  ({ token, label, group, amount: true }) as const;
/** A value no document can change: `MergeField.fixed`. */
const locked = <T extends string>(token: T, label: string, group: string) =>
  ({ token, label, group, fixed: true }) as const;

/** The six lines of a party's address, as `{prefix.field}` variables. */
export type AddressField =
  | "name"
  | "addressLine1"
  | "addressLine2"
  | "city"
  | "statePostal"
  | "country";
export type AddressToken<P extends string> = `${P}.${AddressField}`;

function addressFields<P extends string>(
  prefix: P,
  party: string,
  group = party
): readonly { token: AddressToken<P>; label: string; group: string }[] {
  const field = (name: AddressField, label: string) => ({
    token: `${prefix}.${name}` as AddressToken<P>,
    label: `${party} ${label}`,
    group
  });
  return [
    field("name", "Name"),
    field("addressLine1", "Address"),
    field("addressLine2", "Address Line 2"),
    field("city", "City"),
    field("statePostal", "State and Postal Code"),
    field("country", "Country")
  ];
}

/**
 * Company detail fields shared by the customer/supplier-facing documents
 * (invoice, order, PO, quote, packing slip). Also the field list offered for
 * the footer registration number, which is company data by definition.
 */
export const COMPANY_MERGE_FIELDS = [
  value("company.name", "Company Name", "Company"),
  value("company.city", "Company City", "Company"),
  value("company.country", "Company Country", "Company"),
  value("company.taxId", "Company Tax ID", "Company"),
  value("company.eori", "Company EORI", "Company"),
  value("company.vatNumber", "Company VAT Number", "Company"),
  value("company.registrationNumber", "Company Registration Number", "Company")
] as const satisfies readonly MergeField[];

const SALES_INVOICE_MERGE_FIELDS = [
  locked("invoice.number", "Invoice Number", "Invoice"),
  value("invoice.dateIssued", "Issue Date", "Invoice"),
  value("invoice.dateDue", "Due Date", "Invoice"),
  value("invoice.customerReference", "Customer Reference", "Invoice"),
  locked("invoice.currency", "Currency", "Invoice"),
  value("invoice.salesOrders", "Sales Orders", "Invoice"),
  value("invoice.paymentTerms", "Payment Terms", "Invoice"),
  value("invoice.shippingMethod", "Shipping Method", "Invoice"),
  value("invoice.shippingTerms", "Shipping Terms", "Invoice"),
  value("invoice.incoterm", "Incoterm", "Invoice"),
  value("invoice.sellerTaxId", "Seller Tax ID", "Invoice"),
  figure("invoice.subtotal", "Subtotal", "Totals"),
  figure("invoice.discount", "Discount", "Totals"),
  figure("invoice.addOns", "Add-Ons", "Totals"),
  figure("invoice.shipping", "Shipping", "Totals"),
  figure("invoice.tax", "Tax", "Totals"),
  figure("invoice.total", "Total", "Totals"),
  ...addressFields("customer", "Customer"),
  value("customer.taxId", "Customer Tax ID", "Customer"),
  value("customer.vatNumber", "Customer VAT", "Customer"),
  value("customer.eori", "Customer EORI", "Customer"),
  value("customer.contactName", "Customer Contact", "Customer"),
  value("customer.contactEmail", "Customer Email", "Customer"),
  ...addressFields("shipTo", "Ship To"),
  ...COMPANY_MERGE_FIELDS
] as const satisfies readonly MergeField[];

const SALES_ORDER_MERGE_FIELDS = [
  locked("order.number", "Order Number", "Order"),
  value("order.date", "Order Date", "Order"),
  value("order.customerReference", "Customer Reference", "Order"),
  value("order.requestedDate", "Requested Date", "Order"),
  value("order.promisedDate", "Promised Date", "Order"),
  value("order.paymentTerms", "Payment Terms", "Order"),
  value("order.shippingMethod", "Shipping Method", "Order"),
  value("order.shippingTerms", "Shipping Terms", "Order"),
  value("order.incoterm", "Incoterm", "Order"),
  locked("order.currency", "Currency", "Order"),
  figure("order.subtotal", "Subtotal", "Totals"),
  figure("order.addOns", "Add-Ons", "Totals"),
  figure("order.shipping", "Shipping", "Totals"),
  figure("order.tax", "Tax", "Totals"),
  figure("order.total", "Total", "Totals"),
  ...addressFields("customer", "Customer"),
  value("customer.taxId", "Customer Tax ID", "Customer"),
  value("customer.vatNumber", "Customer VAT", "Customer"),
  value("customer.eori", "Customer EORI", "Customer"),
  ...addressFields("billTo", "Bill To"),
  ...addressFields("shipTo", "Ship To"),
  ...COMPANY_MERGE_FIELDS
] as const satisfies readonly MergeField[];

const SALES_RETURN_ORDER_MERGE_FIELDS = [
  locked("order.number", "RMA Number", "Return"),
  value("order.date", "Order Date", "Return"),
  value("order.expirationDate", "Expiration Date", "Return"),
  value("order.customerReference", "Customer Reference", "Return"),
  locked("order.currency", "Currency", "Return"),
  figure("order.total", "Total", "Totals"),
  ...addressFields("customer", "Customer"),
  ...addressFields("returnTo", "Return To"),
  ...COMPANY_MERGE_FIELDS
] as const satisfies readonly MergeField[];

const PURCHASE_ORDER_MERGE_FIELDS = [
  locked("order.number", "PO Number", "Order"),
  locked("order.id", "PO Number (no revision)", "Order"),
  locked("order.revision", "Revision", "Order"),
  value("order.date", "Order Date", "Order"),
  value("order.requestedDate", "Requested Date", "Order"),
  value("order.promisedDate", "Promised Date", "Order"),
  value("order.paymentTerms", "Payment Terms", "Order"),
  value("order.incoterm", "Incoterm", "Order"),
  value("order.supplierReference", "Supplier Reference", "Order"),
  locked("order.currency", "Currency", "Order"),
  value("order.approvedBy", "Approved By", "Order"),
  value("order.approvedDate", "Approval Date", "Order"),
  value("order.billingEmail", "Billing Email", "Order"),
  figure("order.subtotal", "Subtotal", "Totals"),
  figure("order.shipping", "Shipping", "Totals"),
  figure("order.tax", "Tax", "Totals"),
  figure("order.total", "Total", "Totals"),
  ...addressFields("supplier", "Supplier"),
  value("supplier.taxId", "Supplier Tax ID", "Supplier"),
  value("supplier.vatNumber", "Supplier VAT", "Supplier"),
  value("supplier.eori", "Supplier EORI", "Supplier"),
  value("supplier.contactName", "Supplier Contact", "Supplier"),
  value("supplier.contactEmail", "Supplier Email", "Supplier"),
  value("buyer.name", "Buyer Name", "Buyer"),
  value("buyer.email", "Buyer Email", "Buyer"),
  value("buyer.phone", "Buyer Phone", "Buyer"),
  ...addressFields("deliverTo", "Deliver To"),
  ...COMPANY_MERGE_FIELDS
] as const satisfies readonly MergeField[];

const PURCHASE_RETURN_ORDER_MERGE_FIELDS = [
  locked("order.number", "Return Number", "Return"),
  value("order.date", "Order Date", "Return"),
  value("order.expirationDate", "Expiration Date", "Return"),
  value("order.supplierReference", "Supplier RMA Number", "Return"),
  locked("order.currency", "Currency", "Return"),
  figure("order.total", "Total", "Totals"),
  ...addressFields("supplier", "Supplier"),
  ...addressFields("shipFrom", "Ship From"),
  ...COMPANY_MERGE_FIELDS
] as const satisfies readonly MergeField[];

const PURCHASING_RFQ_MERGE_FIELDS = [
  locked("rfq.number", "RFQ Number", "RFQ"),
  value("rfq.date", "RFQ Date", "RFQ"),
  value("rfq.dueDate", "Due Date", "RFQ"),
  value("rfq.location", "Receiving Location", "RFQ"),
  value("deliverTo.addressLine1", "Delivery Address Line 1", "Deliver To"),
  value("deliverTo.addressLine2", "Delivery Address Line 2", "Deliver To"),
  value(
    "deliverTo.cityStatePostal",
    "Delivery City, State and Postal Code",
    "Deliver To"
  ),
  value("deliverTo.country", "Delivery Country", "Deliver To"),
  value("contact.name", "Buyer Name", "Buyer"),
  value("contact.email", "Buyer Email", "Buyer"),
  ...COMPANY_MERGE_FIELDS
] as const satisfies readonly MergeField[];

const QUOTE_MERGE_FIELDS = [
  locked("quote.number", "Quote Number", "Quote"),
  locked("quote.revision", "Revision", "Quote"),
  value("quote.date", "Date Printed", "Quote"),
  value("quote.expirationDate", "Expiration Date", "Quote"),
  value("quote.customerReference", "Customer Reference", "Quote"),
  value("quote.maxLeadTime", "Max Lead Time", "Quote"),
  value("quote.paymentTerms", "Payment Terms", "Quote"),
  value("quote.incoterm", "Incoterm", "Quote"),
  locked("quote.currency", "Currency", "Quote"),
  figure("quote.subtotal", "Subtotal", "Totals"),
  figure("quote.shipping", "Shipping", "Totals"),
  figure("quote.fees", "Fees", "Totals"),
  figure("quote.tax", "Tax", "Totals"),
  figure("quote.total", "Total", "Totals"),
  ...addressFields("customer", "Customer"),
  value("customer.taxId", "Customer Tax ID", "Customer"),
  value("customer.vatNumber", "Customer VAT", "Customer"),
  value("customer.eori", "Customer EORI", "Customer"),
  value("customer.contactName", "Customer Contact", "Customer"),
  value("customer.contactEmail", "Customer Email", "Customer"),
  ...COMPANY_MERGE_FIELDS
] as const satisfies readonly MergeField[];

const SERVICE_JOB_ESTIMATE_MERGE_FIELDS = [
  locked("estimate.number", "Job Number", "Estimate"),
  value("estimate.date", "Date Printed", "Estimate"),
  figure("estimate.total", "Total", "Totals"),
  value("customer.name", "Customer Name", "Customer"),
  value("site.name", "Site Name", "Customer"),
  value("site.address", "Site Address", "Customer"),
  locked("item.name", "Item", "Item"),
  locked("item.serial", "Serial Number", "Item"),
  value("warranty.labor", "Labor Warranty", "Warranty"),
  value("warranty.parts", "Parts Warranty", "Warranty"),
  ...COMPANY_MERGE_FIELDS
] as const satisfies readonly MergeField[];

const PACKING_SLIP_MERGE_FIELDS = [
  locked("shipment.number", "Shipment Number", "Shipment"),
  value("shipment.trackingNumber", "Tracking Number", "Shipment"),
  value("shipment.date", "Shipment Date", "Shipment"),
  value("shipment.sourceDocument", "Source Document Type", "Shipment"),
  value("shipment.sourceDocumentId", "Source Document Number", "Shipment"),
  value("shipment.customerReference", "Customer PO Number", "Shipment"),
  value("shipment.method", "Shipping Method", "Shipment"),
  value("shipment.paymentTerm", "Payment Terms", "Shipment"),
  // Filled only when the slip lists a dangerous good.
  value("shipment.emergencyPhone", "Emergency Phone", "Shipment"),
  ...addressFields("customer", "Customer"),
  ...COMPANY_MERGE_FIELDS
] as const satisfies readonly MergeField[];

const STOCK_TRANSFER_MERGE_FIELDS = [
  locked("transfer.number", "Transfer Number", "Transfer"),
  value("transfer.location", "Location", "Transfer"),
  value("transfer.assignee", "Assignee", "Transfer"),
  value("transfer.date", "Transfer Date", "Transfer"),
  value("company.name", "Company Name", "Company"),
  value("company.addressLine1", "Company Address", "Company"),
  value("company.addressLine2", "Company Address Line 2", "Company"),
  value("company.city", "Company City", "Company"),
  value("company.statePostal", "Company State and Postal Code", "Company"),
  value("company.country", "Company Country", "Company"),
  value("company.phone", "Company Phone", "Company"),
  value("company.email", "Company Email", "Company"),
  value("company.website", "Company Website", "Company")
] as const satisfies readonly MergeField[];

const JOB_TRAVELER_MERGE_FIELDS = [
  locked("job.number", "Job Number", "Job"),
  value("job.startDate", "Start Date", "Job"),
  value("job.dueDate", "Due Date", "Job"),
  value("job.deadlineType", "Deadline Type", "Job"),
  figure("job.quantity", "Quantity", "Job"),
  figure("job.scrapQuantity", "Scrap Quantity", "Job"),
  locked("job.unit", "Unit of Measure", "Job"),
  value("job.salesOrder", "Sales Order", "Job"),
  locked("job.methodRevision", "Method Revision", "Job"),
  locked("job.batchNumber", "Batch or Serial Number", "Job"),
  locked("item.readableId", "Item ID", "Item"),
  locked("item.name", "Item Name", "Item"),
  locked("item.trackingType", "Tracking Type", "Item"),
  value("customer.name", "Customer Name", "Customer"),
  value("company.name", "Company Name", "Company"),
  value("company.city", "Company City", "Company"),
  value("company.country", "Company Country", "Company")
] as const satisfies readonly MergeField[];

// The record is evidence: no document can give one of its values another value.
// No quantity: a figure must print in a default text, and record values print from code.
const PRODUCTION_RECORD_MERGE_FIELDS = [
  locked("job.number", "Job Number", "Job"),
  locked("job.item", "Item", "Job"),
  locked("job.location", "Location", "Job"),
  locked("job.startDate", "Start Date", "Job"),
  locked("job.endDate", "End Date", "Job"),
  locked("record.version", "Version", "Production Record"),
  locked("record.reviewedBy", "Reviewed By", "Production Record"),
  locked("record.reviewedDate", "Review Date", "Production Record"),
  locked("record.confirmedBy", "Confirmed By", "Production Record"),
  locked("record.confirmedDate", "Confirmation Date", "Production Record"),
  locked("company.name", "Company Name", "Company")
] as const satisfies readonly MergeField[];

const ISSUE_MERGE_FIELDS = [
  locked("issue.number", "Issue Number", "Issue"),
  value("issue.name", "Issue Name", "Issue"),
  value("issue.status", "Status", "Issue"),
  value("issue.openDate", "Open Date", "Issue"),
  value("issue.closeDate", "Close Date", "Issue"),
  value("issue.type", "Issue Type", "Issue"),
  value("issue.initiatedBy", "Initiated By", "Issue"),
  value("company.name", "Company Name", "Company"),
  value("company.city", "Company City", "Company"),
  value("company.country", "Company Country", "Company")
] as const satisfies readonly MergeField[];

const TRACKING_LABEL_MERGE_FIELDS = [
  value("item.id", "Item ID", "Item"),
  value("item.revision", "Revision", "Item"),
  value("label.quantity", "Quantity", "Label"),
  value("label.trackingType", "Tracking Type", "Label"),
  value("label.number", "Serial / Batch Number", "Label"),
  value("label.trackedEntityId", "Tracked Entity ID", "Label"),
  value("label.travelerUrl", "Traveler Link", "Label"),
  value("label.expirationDate", "Expiry Date", "Label"),
  value("item.shelfLifeType", "Shelf Life Type", "Item"),
  value("company.name", "Company Name", "Company"),
  value("company.city", "Company City", "Company"),
  value("company.country", "Company Country", "Company")
] as const satisfies readonly MergeField[];
/** The fields of table rows, each defined once, so a flag cannot differ by document. */
const LINE = {
  number: locked("line.number", "Line Number", "Line"),
  description: value("line.description", "Line Item", "Line"),
  descriptionText: value("line.description", "Line Description", "Line"),
  details: value("line.details", "Line Details", "Line"),
  operation: value("line.operation", "Line Operation", "Line"),
  // The row under the title, filled only when the title leaves the number out.
  supplierPartId: value(
    "line.supplierPartId",
    "Line Supplier Part ID Row",
    "Line"
  ),
  supplierPartNumber: value(
    "line.supplierPartNumber",
    "Line Supplier Part Number",
    "Line"
  ),
  customerPartId: value("line.customerPartId", "Line Customer Part ID", "Line"),
  customerPartRevision: value(
    "line.customerPartRevision",
    "Line Customer Part Revision",
    "Line"
  ),
  item: value("line.item", "Line Item ID", "Line"),
  itemId: value("line.itemId", "Item ID", "Line"),
  itemName: value("line.itemName", "Item Name", "Line"),
  quantity: figure("line.quantity", "Quantity", "Line"),
  unit: locked("line.unit", "Unit of Measure", "Line"),
  unitPrice: figure("line.unitPrice", "Unit Price", "Line"),
  discountPercent: locked("line.discountPercent", "Discount Percent", "Line"),
  total: figure("line.total", "Line Total", "Line"),
  shipping: figure("line.shipping", "Line Shipping", "Line"),
  addOn: figure("line.addOn", "Line Add-On", "Line"),
  nonTaxableAddOn: figure(
    "line.nonTaxableAddOn",
    "Line Non-Taxable Add-On",
    "Line"
  ),
  taxPercent: locked("line.taxPercent", "Tax Percent", "Line"),
  taxAmount: figure("line.taxAmount", "Tax Amount", "Line"),
  netValue: figure("line.netValue", "Net Value", "Line"),
  requiredDate: value("line.requiredDate", "Required Date", "Line"),
  promisedDate: value("line.promisedDate", "Line Promised Date", "Line"),
  // A delivery schedule's line: its place among the schedule's deliveries.
  deliveryNumber: locked("line.deliveryNumber", "Delivery Number", "Line"),
  deliveryCount: locked("line.deliveryCount", "Delivery Count", "Line"),
  from: value("line.from", "From Storage Unit", "Line"),
  to: value("line.to", "To Storage Unit", "Line"),
  reason: value("line.reason", "Return Reason", "Line"),
  shippedQuantity: figure("line.shippedQuantity", "Shipped Quantity", "Line"),
  orderQuantity: figure("line.orderQuantity", "Ordered Quantity", "Line"),
  serialBatch: locked("line.serialBatch", "Serial / Batch Number", "Line"),
  trackedEntityId: locked("line.trackedEntityId", "Tracked Entity ID", "Line"),
  expirationDate: locked("line.expirationDate", "Expiry Date", "Line"),
  shelfLifeType: value("line.shelfLifeType", "Shelf Life Type", "Line"),
  // Built from the classification, whose wording and order the regulations fix.
  dangerousGoods: locked(
    "line.dangerousGoods",
    "Dangerous Goods Description",
    "Line"
  ),
  // A summary row per tax component (`taxComponent`).
  taxName: locked("tax.name", "Tax Component", "Tax"),
  taxRate: locked("tax.rate", "Tax Component Rate", "Tax"),
  taxBase: figure("tax.base", "Tax Component Base", "Tax")
} as const satisfies Record<string, MergeField>;

const RETURN_ORDER_LINE_FIELDS = [
  LINE.number,
  LINE.itemId,
  LINE.itemName,
  LINE.quantity,
  LINE.unit,
  LINE.unitPrice,
  LINE.reason
] as const satisfies readonly MergeField[];

const QUOTE_LINE_MERGE_FIELDS = [
  LINE.number,
  LINE.description,
  LINE.details,
  LINE.itemId,
  LINE.customerPartId,
  LINE.customerPartRevision,
  figure("price.quantity", "Quantity", "Price"),
  figure("price.unitPrice", "Unit Price", "Price"),
  figure("price.taxAndFees", "Tax and Fees", "Price"),
  value("price.leadTime", "Lead Time", "Price"),
  figure("price.total", "Total", "Price"),
  figure("price.shipping", "Shipping", "Price"),
  locked("price.taxPercent", "Tax Percent", "Price"),
  figure("price.tax", "Tax Amount", "Price"),
  value("charge.description", "Charge Name", "Charge"),
  figure("charge.amount", "Charge Amount", "Charge"),
  LINE.taxName,
  LINE.taxRate,
  LINE.taxBase
] as const satisfies readonly MergeField[];

const SERVICE_JOB_ESTIMATE_LINE_MERGE_FIELDS = [
  LINE.descriptionText,
  LINE.quantity,
  LINE.unitPrice,
  LINE.total
] as const satisfies readonly MergeField[];

const JOB_TRAVELER_LINE_MERGE_FIELDS = [
  locked("operation.seq", "Sequence", "Operation"),
  value("operation.description", "Operation", "Operation"),
  value("operation.setupTime", "Setup Time", "Operation"),
  value("operation.laborTime", "Labor Time", "Operation"),
  value("operation.machineTime", "Machine Time", "Operation"),
  value("operation.batch", "Batch", "Operation"),
  value("step.name", "Step Name", "Procedure Step"),
  value("material.itemId", "Material Item", "Material"),
  value("material.description", "Material Description", "Material"),
  figure("material.quantity", "Material Quantity", "Material"),
  locked("material.unit", "Material Unit", "Material")
] as const satisfies readonly MergeField[];

const ISSUE_LINE_MERGE_FIELDS = [
  value("task.action", "Action", "Task"),
  value("task.supplier", "Task Supplier", "Task"),
  value("task.assignee", "Task Assignee", "Task"),
  value("task.completedDate", "Completed Date", "Task"),
  value("inspection.step", "Inspection Step", "Inspection"),
  value("inspection.job", "Inspection Job", "Inspection"),
  value("inspection.recordedBy", "Recorded By", "Inspection"),
  value("inspection.date", "Inspection Date", "Inspection"),
  value("association.id", "Linked Record", "Association"),
  value("association.disposition", "Disposition", "Association"),
  figure("association.quantity", "Quantity", "Association"),
  value("reviewer.title", "Reviewer", "Reviewer"),
  value("reviewer.status", "Review Status", "Reviewer")
] as const satisfies readonly MergeField[];

const SALES_ORDER_LINE_MERGE_FIELDS = [
  LINE.number,
  LINE.description,
  LINE.details,
  LINE.promisedDate,
  LINE.deliveryNumber,
  LINE.deliveryCount,
  LINE.itemId,
  LINE.customerPartId,
  LINE.customerPartRevision,
  LINE.quantity,
  LINE.unit,
  LINE.unitPrice,
  LINE.total,
  LINE.shipping,
  LINE.addOn,
  LINE.nonTaxableAddOn,
  LINE.taxPercent,
  LINE.taxAmount,
  LINE.taxName,
  LINE.taxRate,
  LINE.taxBase
] as const satisfies readonly MergeField[];

const SALES_INVOICE_LINE_MERGE_FIELDS = [
  LINE.number,
  LINE.description,
  LINE.details,
  LINE.itemId,
  LINE.customerPartId,
  LINE.customerPartRevision,
  LINE.quantity,
  LINE.unit,
  LINE.unitPrice,
  LINE.discountPercent,
  LINE.total,
  LINE.shipping,
  LINE.addOn,
  LINE.nonTaxableAddOn,
  LINE.taxAmount,
  LINE.taxPercent,
  LINE.taxName,
  LINE.taxRate,
  LINE.taxBase
] as const satisfies readonly MergeField[];

const STOCK_TRANSFER_LINE_MERGE_FIELDS = [
  LINE.number,
  LINE.description,
  LINE.itemId,
  LINE.from,
  LINE.to,
  LINE.quantity,
  LINE.unit
] as const satisfies readonly MergeField[];

const PURCHASE_ORDER_LINE_MERGE_FIELDS = [
  LINE.number,
  LINE.description,
  LINE.details,
  LINE.itemId,
  LINE.supplierPartId,
  LINE.supplierPartNumber,
  LINE.operation,
  LINE.quantity,
  LINE.unit,
  LINE.requiredDate,
  LINE.unitPrice,
  LINE.netValue,
  LINE.taxAmount,
  LINE.taxPercent,
  LINE.shipping,
  LINE.total
] as const satisfies readonly MergeField[];

const PURCHASING_RFQ_LINE_MERGE_FIELDS = [
  LINE.number,
  LINE.item,
  LINE.descriptionText,
  LINE.quantity,
  LINE.unit
] as const satisfies readonly MergeField[];

const PACKING_SLIP_LINE_MERGE_FIELDS = [
  LINE.item,
  LINE.descriptionText,
  LINE.itemId,
  LINE.customerPartId,
  LINE.customerPartRevision,
  LINE.shippedQuantity,
  LINE.orderQuantity,
  LINE.unit,
  LINE.serialBatch,
  LINE.trackedEntityId,
  LINE.expirationDate,
  LINE.shelfLifeType,
  LINE.dangerousGoods,
  value("unit.name", "Rental Unit Name", "Rental Unit"),
  value("unit.assetId", "Rental Asset ID", "Rental Unit"),
  figure("unit.quantity", "Rental Quantity", "Rental Unit"),
  locked("unit.serial", "Rental Serial", "Rental Unit")
] as const satisfies readonly MergeField[];

/**
 * Standard layout for a transactional document (quote, order, invoice, PO).
 * Mirrors the hardcoded section order in the existing PDFs so output is
 * identical until a user customizes. Built-in blocks use stable ids (not
 * nanoid) so defaults are deterministic.
 */
function transactionalBlocks(): DocumentBlock[] {
  return [
    {
      id: "watermark",
      type: "watermark",
      visible: true,
      opacity: 0.07,
      placement: "center",
      size: 50
    },
    { id: "header", type: "header", visible: true },
    { id: "parties", type: "parties", visible: true },
    { id: "notes", type: "notes", visible: true },
    { id: "lineItems", type: "lineItems", visible: true },
    { id: "summary", type: "summary", visible: true },
    { id: "terms", type: "terms", visible: true }
  ];
}

/**
 * Layout for a return document (RMA / supplier return): transactional chrome
 * but no summary block — the line-items table carries its own total row.
 */
function returnOrderBlocks(): DocumentBlock[] {
  return [
    { id: "header", type: "header", visible: true },
    { id: "parties", type: "parties", visible: true },
    { id: "lineItems", type: "lineItems", visible: true },
    { id: "notes", type: "notes", visible: true },
    { id: "terms", type: "terms", visible: true }
  ];
}

/**
 * Layout for a purchasing RFQ, read as a letter: letterhead, the request,
 * the items, the sign-off (notes block), then the terms. No summary block —
 * nothing is priced; the supplier quotes in their own format.
 */
function rfqBlocks(): DocumentBlock[] {
  return [
    { id: "header", type: "header", visible: true },
    { id: "parties", type: "parties", visible: true },
    { id: "lineItems", type: "lineItems", visible: true },
    { id: "notes", type: "notes", visible: true },
    { id: "terms", type: "terms", visible: true }
  ];
}

/** A service job's estimate: who and what, the priced work, the total, the closing note. */
function serviceJobEstimateBlocks(): DocumentBlock[] {
  return [
    { id: "header", type: "header", visible: true },
    { id: "parties", type: "parties", visible: true },
    { id: "lineItems", type: "lineItems", visible: true },
    { id: "summary", type: "summary", visible: true },
    { id: "notes", type: "notes", visible: true }
  ];
}

/** Standard layout for a fulfillment document (packing slip): no summary. */
function fulfillmentBlocks(): DocumentBlock[] {
  return [
    { id: "header", type: "header", visible: true },
    { id: "parties", type: "parties", visible: true },
    { id: "details", type: "details", visible: true },
    { id: "lineItems", type: "lineItems", visible: true },
    { id: "notes", type: "notes", visible: true },
    { id: "terms", type: "terms", visible: true }
  ];
}

/** Internal warehouse doc (stock transfer): header + details + line items. */
function transferBlocks(): DocumentBlock[] {
  return [
    { id: "header", type: "header", visible: true },
    { id: "details", type: "details", visible: true },
    { id: "lineItems", type: "lineItems", visible: true }
  ];
}

/** Manufacturing routing doc (job traveler): header + job box + ops + notes. */
function jobTravelerBlocks(): DocumentBlock[] {
  return [
    { id: "header", type: "header", visible: true },
    { id: "jobDetails", type: "jobDetails", visible: true },
    {
      id: "operations",
      type: "operations",
      visible: true,
      showWorkInstructions: false,
      showQrCodes: true
    },
    { id: "notes", type: "notes", visible: true }
  ];
}

/** Production Record: letterhead, identification, the five tables, sign-off. */
function productionRecordBlocks(): DocumentBlock[] {
  return [
    { id: "header", type: "header", visible: true },
    { id: "recordIdentification", type: "recordIdentification", visible: true },
    { id: "recordMaterials", type: "recordMaterials", visible: true },
    { id: "recordSteps", type: "recordSteps", visible: true },
    { id: "recordScrap", type: "recordScrap", visible: true },
    { id: "recordOutput", type: "recordOutput", visible: true },
    { id: "recordPurchases", type: "recordPurchases", visible: true },
    { id: "recordSignOff", type: "recordSignOff", visible: true }
  ];
}

/**
 * Tracking label: per-field elements stacked vertically inside each label tile.
 * No header/footer chrome belongs to the label body itself.
 */
function labelBlocks(): DocumentBlock[] {
  return [
    { id: "labelHeading", type: "labelHeading", visible: true },
    { id: "labelRevision", type: "labelRevision", visible: true },
    { id: "labelQuantity", type: "labelQuantity", visible: true },
    { id: "labelTracking", type: "labelTracking", visible: true },
    {
      id: "labelLogo",
      type: "labelLogo",
      visible: false,
      variant: "mark"
    },
    {
      id: "labelCode",
      type: "labelBarcode",
      visible: true,
      symbology: "qrcode",
      value: "{label.travelerUrl}",
      placement: "right"
    },
    {
      id: "labelEntityId",
      type: "labelEntityId",
      visible: true,
      value: "{label.trackedEntityId}"
    }
  ];
}

/** Quality doc (issue): header + details + associations + notes + tasks + MRB. */
function issueBlocks(): DocumentBlock[] {
  return [
    { id: "header", type: "header", visible: true },
    { id: "issueDetails", type: "issueDetails", visible: true },
    { id: "associations", type: "associations", visible: true },
    { id: "notes", type: "notes", visible: true },
    { id: "actionTasks", type: "actionTasks", visible: true },
    { id: "reviewers", type: "reviewers", visible: true }
  ];
}
export type DocumentGroup =
  | "Sales"
  | "Purchasing"
  | "Inventory"
  | "Production"
  | "Quality"
  | "Labels";

/**
 * Which user-authored extension blocks a document supports:
 * - "all": rich text, key-value, custom field, spacer, shared section.
 * - "text": only the plain-text blocks (rich text, key-value, custom field) —
 *   used by labels, where every block must also be renderable as ZPL text.
 */
export type ExtensionSupport = "all" | "text";

/** What one record's edit of a document adds to its template. */
export interface DocumentEditDefinition {
  /** Values this edit keeps as each record prints them, though its template lets one document change them. */
  lockedTokens?: readonly string[];
}

/** Everything the engine and the editor know about one document type. */
export interface DocumentDefinition {
  label: string;
  group: DocumentGroup;
  /** The default template's blocks, in print order. */
  blocks: DocumentBlock[];
  /** The default Line Items block wraps its item text instead of ending it in an ellipsis. */
  wrapsLineItemText?: true;
  /** The page is the label: it prints on a label size the user picks, with no page header or footer. */
  printsOnLabelStock?: true;
  /** The Line Items block can print each line's supplier part id. */
  printsSupplierPartIds?: true;
  texts: DocumentTextCatalog;
  /** The document texts that print in the header; the footer panel has the rest. */
  headerTexts: readonly string[];
  /** The variables the document's texts can print. */
  mergeFields: readonly MergeField[];
  /** The variables of one table row (`LINE_MERGE_FIELDS`). */
  lineMergeFields: readonly MergeField[];
  /** Defaults to "all". */
  extensions?: ExtensionSupport;
  /**
   * Which theme colors apply (drives the editor's Colors tab + the rendered
   * palette). "full" = accent bar + headings + body; "text" = headings + body
   * only (no accent bar); omitted = none (labels, fixed-palette internal docs).
   */
  themeColors?: "full" | "text";
  /** The document prints its values from code as recorded, so the editor offers no value to change. */
  valuesAsRecorded?: true;
  /** The `documentEdit` types that print with this template; labels belong to an item, not a document. */
  editTypes: Readonly<Record<string, DocumentEditDefinition>>;
}

/** One definition per document type, in the editor's picker order. */
export const DOCUMENT_DEFINITIONS = {
  quote: {
    label: "Quote",
    group: "Sales",
    themeColors: "full",
    blocks: transactionalBlocks(),
    texts: quoteTexts,
    headerTexts: ["title", "documentNumber"],
    mergeFields: QUOTE_MERGE_FIELDS,
    lineMergeFields: QUOTE_LINE_MERGE_FIELDS,
    editTypes: { quote: {} }
  },
  salesOrder: {
    label: "Sales Order",
    group: "Sales",
    themeColors: "full",
    blocks: transactionalBlocks(),
    texts: salesOrderTexts,
    headerTexts: ["title", "documentNumber"],
    mergeFields: SALES_ORDER_MERGE_FIELDS,
    lineMergeFields: SALES_ORDER_LINE_MERGE_FIELDS,
    editTypes: { salesOrder: {} }
  },
  salesInvoice: {
    label: "Sales Invoice",
    group: "Sales",
    themeColors: "full",
    blocks: transactionalBlocks(),
    // An invoice line's description is the whole story of what is billed —
    // a rental or contract period, its days and rate.
    wrapsLineItemText: true,
    texts: salesInvoiceTexts,
    headerTexts: ["title", "documentNumber"],
    mergeFields: SALES_INVOICE_MERGE_FIELDS,
    lineMergeFields: SALES_INVOICE_LINE_MERGE_FIELDS,
    editTypes: {
      salesInvoice: {},
      // A rental agreement's edit prints its invoices. Each invoice the
      // agreement drafts prints its own dates.
      rentalAgreementInvoice: {
        lockedTokens: ["invoice.dateIssued", "invoice.dateDue"]
      }
    }
  },
  salesReturnOrder: {
    label: "RMA",
    group: "Sales",
    themeColors: "full",
    blocks: returnOrderBlocks(),
    texts: salesReturnOrderTexts,
    headerTexts: ["title", "documentNumber"],
    mergeFields: SALES_RETURN_ORDER_MERGE_FIELDS,
    lineMergeFields: RETURN_ORDER_LINE_FIELDS,
    editTypes: { salesReturnOrder: {} }
  },
  serviceJobEstimate: {
    label: "Service Estimate",
    group: "Sales",
    themeColors: "text",
    blocks: serviceJobEstimateBlocks(),
    // A line's work is written out in full, as the estimate always printed it.
    wrapsLineItemText: true,
    texts: serviceJobEstimateTexts,
    headerTexts: ["title", "documentNumber"],
    mergeFields: SERVICE_JOB_ESTIMATE_MERGE_FIELDS,
    lineMergeFields: SERVICE_JOB_ESTIMATE_LINE_MERGE_FIELDS,
    editTypes: { serviceJobEstimate: {} }
  },
  purchasingRfq: {
    label: "Request for Quote",
    group: "Purchasing",
    themeColors: "full",
    blocks: rfqBlocks(),
    texts: purchasingRfqTexts,
    headerTexts: ["title"],
    mergeFields: PURCHASING_RFQ_MERGE_FIELDS,
    lineMergeFields: PURCHASING_RFQ_LINE_MERGE_FIELDS,
    editTypes: { purchasingRfq: {} }
  },
  purchaseOrder: {
    label: "Purchase Order",
    group: "Purchasing",
    themeColors: "full",
    blocks: [
      ...transactionalBlocks(),
      { id: "approval", type: "approval", visible: true }
    ],
    // A purchase order line's description is what the supplier makes or
    // ships to: dimensions, finish, certificates.
    wrapsLineItemText: true,
    printsSupplierPartIds: true,
    texts: purchaseOrderTexts,
    headerTexts: ["title", "documentNumber"],
    mergeFields: PURCHASE_ORDER_MERGE_FIELDS,
    lineMergeFields: PURCHASE_ORDER_LINE_MERGE_FIELDS,
    editTypes: { purchaseOrder: {} }
  },
  purchaseReturnOrder: {
    label: "Supplier Return",
    group: "Purchasing",
    themeColors: "full",
    blocks: returnOrderBlocks(),
    texts: purchaseReturnOrderTexts,
    headerTexts: ["title", "documentNumber", "supplierRmaNumber"],
    mergeFields: PURCHASE_RETURN_ORDER_MERGE_FIELDS,
    lineMergeFields: RETURN_ORDER_LINE_FIELDS,
    editTypes: { purchaseReturnOrder: {} }
  },
  packingSlip: {
    label: "Packing Slip",
    group: "Inventory",
    themeColors: "full",
    blocks: fulfillmentBlocks(),
    texts: packingSlipTexts,
    headerTexts: [
      "title",
      "documentNumber",
      "rentalTitle",
      "receivingReportTitle"
    ],
    mergeFields: PACKING_SLIP_MERGE_FIELDS,
    lineMergeFields: PACKING_SLIP_LINE_MERGE_FIELDS,
    editTypes: { packingSlip: {} }
  },
  stockTransfer: {
    label: "Stock Transfer",
    group: "Inventory",
    themeColors: "full",
    blocks: transferBlocks(),
    texts: stockTransferTexts,
    headerTexts: ["title", "documentNumber"],
    mergeFields: STOCK_TRANSFER_MERGE_FIELDS,
    lineMergeFields: STOCK_TRANSFER_LINE_MERGE_FIELDS,
    editTypes: { stockTransfer: {} }
  },
  jobTraveler: {
    label: "Job Traveler",
    group: "Production",
    blocks: jobTravelerBlocks(),
    texts: jobTravelerTexts,
    headerTexts: ["title", "documentNumber", "salesOrderPrefix"],
    mergeFields: JOB_TRAVELER_MERGE_FIELDS,
    lineMergeFields: JOB_TRAVELER_LINE_MERGE_FIELDS,
    editTypes: { jobTraveler: {} }
  },
  productionRecord: {
    label: "Production Record",
    group: "Production",
    valuesAsRecorded: true,
    blocks: productionRecordBlocks(),
    texts: productionRecordTexts,
    headerTexts: ["title"],
    mergeFields: PRODUCTION_RECORD_MERGE_FIELDS,
    lineMergeFields: [],
    editTypes: { productionRecord: {} }
  },
  issue: {
    label: "Issue",
    group: "Quality",
    themeColors: "text",
    blocks: issueBlocks(),
    texts: issueTexts,
    headerTexts: ["title", "documentNumber"],
    mergeFields: ISSUE_MERGE_FIELDS,
    lineMergeFields: ISSUE_LINE_MERGE_FIELDS,
    editTypes: { issue: {} }
  },
  trackingLabel: {
    label: "Tracking Label",
    group: "Labels",
    extensions: "text",
    printsOnLabelStock: true,
    blocks: labelBlocks(),
    texts: trackingLabelTexts,
    headerTexts: [],
    mergeFields: TRACKING_LABEL_MERGE_FIELDS,
    lineMergeFields: [],
    editTypes: {}
  }
} satisfies Record<string, DocumentDefinition>;

type DocumentDefinitions = typeof DOCUMENT_DEFINITIONS;
type DocumentTypeName = keyof DocumentDefinitions;

/** Every document type with a template, in the editor's picker order. */
export const DOCUMENT_TEMPLATE_TYPES = Object.keys(DOCUMENT_DEFINITIONS) as [
  DocumentTypeName,
  ...DocumentTypeName[]
];

/** One value per document type, read from its definition. */
export function mapDocumentDefinitions<R>(
  read: (definition: DocumentDefinition, type: DocumentTypeName) => R
): Record<DocumentTypeName, R> {
  return Object.fromEntries(
    DOCUMENT_TEMPLATE_TYPES.map((type) => [
      type,
      read(DOCUMENT_DEFINITIONS[type], type)
    ])
  ) as Record<DocumentTypeName, R>;
}

/** Every `documentEdit` type, from the definitions' `editTypes`. */
export type DocumentEditType = {
  [K in DocumentTypeName]: keyof DocumentDefinitions[K]["editTypes"] & string;
}[DocumentTypeName];

/** One document type's definition, with every optional field readable. */
export function documentDefinition(type: DocumentTypeName): DocumentDefinition {
  return DOCUMENT_DEFINITIONS[type];
}

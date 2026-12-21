// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { addressTexts, cell, FOOTER_TEXTS, valueOf } from "./shared";
import type { DocumentTextCatalog } from "./types";

export const purchaseOrderTexts = {
  document: [
    { key: "title", role: "heading", default: "Purchase Order" },
    { key: "documentNumber", role: "field", default: "{order.number}" },
    ...FOOTER_TEXTS
  ],
  parties: [
    { key: "supplier", role: "heading", default: "Supplier" },
    ...addressTexts("supplier"),
    {
      key: "supplierTaxId",
      role: "field",
      default: "Tax ID: {supplier.taxId}"
    },
    { key: "supplierVat", role: "field", default: "VAT: {supplier.vatNumber}" },
    { key: "supplierEori", role: "field", default: "EORI: {supplier.eori}" },
    {
      key: "supplierContact",
      role: "field",
      default: "Contact: {supplier.contactName}"
    },
    {
      key: "supplierEmail",
      role: "field",
      default: "Email: {supplier.contactEmail}"
    },
    { key: "orderInfo", role: "heading", default: "Order Info" },
    { key: "poNumber", role: "field", default: "PO Number: {order.id}" },
    { key: "date", role: "field", default: "Date: {order.date}" },
    { key: "currency", role: "field", default: "Currency: {order.currency}" },
    {
      key: "reference",
      role: "field",
      default: "Reference: {order.supplierReference}"
    },
    {
      key: "requested",
      role: "field",
      default: "Requested: {order.requestedDate}"
    },
    {
      key: "promised",
      role: "field",
      default: "Promised: {order.promisedDate}"
    },
    {
      key: "paymentTerms",
      role: "field",
      default: "Payment Terms: {order.paymentTerms}"
    },
    { key: "incoterm", role: "field", default: "Incoterm: {order.incoterm}" },
    { key: "companyVat", role: "field", default: "VAT: {company.vatNumber}" },
    { key: "companyEori", role: "field", default: "EORI: {company.eori}" },
    { key: "buyerContact", role: "field", default: "Contact: {buyer.name}" },
    { key: "buyerEmail", role: "field", default: "Email: {buyer.email}" },
    { key: "buyerPhone", role: "field", default: "Phone: {buyer.phone}" },
    {
      key: "billingEnquiries",
      role: "field",
      default: "Billing documents and enquiries:"
    },
    valueOf("billingEmail", "{order.billingEmail}", "billingEnquiries"),
    { key: "deliverTo", role: "heading", default: "Deliver To" },
    ...addressTexts("deliverTo")
  ],
  notes: [
    { key: "notes", role: "heading", default: "Notes" },
    { key: "none", role: "text", default: "None" }
  ],
  lineItems: [
    { key: "number", role: "column", default: "#" },
    cell("numberCell", "{line.number}", "number", "line"),
    { key: "description", role: "text", default: "Description" },
    cell("descriptionCell", "{line.description}", "description", "line"),
    cell("detailsCell", "{line.details}", "description", "line"),
    cell(
      "supplierPartCell",
      "Supplier Part ID: {line.supplierPartId}",
      "description",
      "line"
    ),
    cell("operationCell", "{line.operation}", "description", "line"),
    cell("shipping", "Shipping: {line.shipping}", "description", "line"),
    { key: "qty", role: "column", default: "Qty" },
    cell("qtyCell", "{line.quantity}", "qty", "line"),
    { key: "uom", role: "column", default: "UOM" },
    cell("uomCell", "{line.unit}", "uom", "line"),
    { key: "required", role: "column", default: "Required" },
    cell("requiredCell", "{line.requiredDate}", "required", "line"),
    { key: "unitPrice", role: "column", default: "Unit Price" },
    cell("unitPriceCell", "{line.unitPrice}", "unitPrice", "line"),
    { key: "netValue", role: "column", default: "Net Value" },
    cell("netValueCell", "{line.netValue}", "netValue", "line"),
    { key: "taxValue", role: "column", default: "Tax Value" },
    cell("taxValueCell", "{line.taxAmount}", "taxValue", "line"),
    cell("taxPercentCell", "{line.taxPercent}", "taxValue", "line"),
    { key: "total", role: "column", default: "Total" },
    cell("totalCell", "{line.total}", "total", "line")
  ],
  summary: [
    { key: "subtotal", role: "text", default: "Subtotal ({order.currency})" },
    valueOf("subtotalValue", "{order.subtotal}", "subtotal"),
    { key: "shipping", role: "text", default: "Shipping ({order.currency})" },
    valueOf("shippingValue", "{order.shipping}", "shipping"),
    { key: "taxValue", role: "value", default: "{order.tax}" },
    { key: "total", role: "text", default: "Total ({order.currency})" },
    valueOf("totalValue", "{order.total}", "total")
  ],
  terms: [
    {
      key: "termsAndConditions",
      role: "heading",
      default: "Terms & Conditions"
    }
  ]
} as const satisfies DocumentTextCatalog;

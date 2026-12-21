// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { addressTexts, cell, FOOTER_TEXTS, valueOf } from "./shared";
import type { DocumentTextCatalog } from "./types";

export const salesInvoiceTexts = {
  document: [
    { key: "title", role: "heading", default: "Invoice" },
    { key: "documentNumber", role: "field", default: "{invoice.number}" },
    ...FOOTER_TEXTS
  ],
  parties: [
    { key: "billTo", role: "heading", default: "Bill To" },
    ...addressTexts("billTo", "customer"),
    { key: "taxId", role: "field", default: "Tax ID: {customer.taxId}" },
    { key: "vat", role: "field", default: "VAT: {customer.vatNumber}" },
    { key: "eori", role: "field", default: "EORI: {customer.eori}" },
    {
      key: "contact",
      role: "field",
      default: "Contact: {customer.contactName}"
    },
    { key: "email", role: "field", default: "Email: {customer.contactEmail}" },
    { key: "invoiceDetails", role: "heading", default: "Invoice Details" },
    {
      key: "dateIssued",
      role: "field",
      default: "Date Issued: {invoice.dateIssued}"
    },
    { key: "dueDate", role: "field", default: "Due Date: {invoice.dateDue}" },
    {
      key: "customerRef",
      role: "field",
      default: "Customer Ref: {invoice.customerReference}"
    },
    // One row: "Sales Order:" for one order, "Sales Orders:" for several.
    // Hiding `salesOrder` hides the row either way.
    {
      key: "salesOrder",
      role: "field",
      default: "Sales Order: {invoice.salesOrders}"
    },
    {
      key: "salesOrders",
      role: "text",
      default: "Sales Orders: {invoice.salesOrders}"
    },
    {
      key: "paymentTerms",
      role: "field",
      default: "Payment Terms: {invoice.paymentTerms}"
    },
    {
      key: "shipping",
      role: "field",
      default: "Shipping: {invoice.shippingMethod}"
    },
    {
      key: "shippingTerms",
      role: "field",
      default: "Shipping Terms: {invoice.shippingTerms}"
    },
    { key: "incoterm", role: "field", default: "Incoterm: {invoice.incoterm}" },
    // The seller's own tax number: its registration, else its tax ID.
    {
      key: "sellerTaxId",
      role: "field",
      default: "Seller Tax ID: {invoice.sellerTaxId}"
    },
    { key: "shipTo", role: "heading", default: "Ship To" },
    ...addressTexts("shipTo")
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
    { key: "taxAndFees", role: "text", default: "Tax & Fees" },
    { key: "shipping", role: "text", default: "- Shipping" },
    cell("shippingValue", "{line.shipping}", "shipping", "line"),
    { key: "addOn", role: "text", default: "- Add-On" },
    cell("addOnValue", "{line.addOn}", "addOn", "line"),
    { key: "nonTaxableAddOn", role: "text", default: "- Non-Taxable Add-On" },
    cell(
      "nonTaxableAddOnValue",
      "{line.nonTaxableAddOn}",
      "nonTaxableAddOn",
      "line"
    ),
    {
      key: "tax",
      role: "text",
      default: "- Tax ({line.taxPercent})",
      row: "line"
    },
    cell("taxValue", "{line.taxAmount}", "tax", "line"),
    { key: "qty", role: "column", default: "Qty" },
    cell("qtyCell", "{line.quantity} {line.unit}", "qty", "line"),
    { key: "unitPrice", role: "column", default: "Unit Price" },
    cell("unitPriceCell", "{line.unitPrice}", "unitPrice", "line"),
    cell("discountCell", "{line.discountPercent}", "unitPrice", "line"),
    { key: "total", role: "column", default: "Total" },
    cell("totalCell", "{line.total}", "total", "line")
  ],
  summary: [
    { key: "subtotal", role: "text", default: "Subtotal ({invoice.currency})" },
    valueOf("subtotalValue", "{invoice.subtotal}", "subtotal"),
    { key: "discount", role: "text", default: "Discount ({invoice.currency})" },
    valueOf("discountValue", "{invoice.discount}", "discount"),
    { key: "addOns", role: "text", default: "Add-Ons ({invoice.currency})" },
    valueOf("addOnsValue", "{invoice.addOns}", "addOns"),
    { key: "shipping", role: "text", default: "Shipping ({invoice.currency})" },
    valueOf("shippingValue", "{invoice.shipping}", "shipping"),
    { key: "taxValue", role: "value", default: "{invoice.tax}" },
    {
      key: "taxComponent",
      role: "text",
      default: "{tax.name} {tax.rate} on {tax.base} ({invoice.currency})",
      row: "tax"
    },
    { key: "total", role: "text", default: "Total ({invoice.currency})" },
    valueOf("totalValue", "{invoice.total}", "total")
  ],
  terms: [
    {
      key: "termsAndConditions",
      role: "heading",
      default: "Terms & Conditions"
    }
  ]
} as const satisfies DocumentTextCatalog;

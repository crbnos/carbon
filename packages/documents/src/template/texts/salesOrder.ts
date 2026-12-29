// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { addressTexts, cell, FOOTER_TEXTS, valueOf } from "./shared";
import type { DocumentTextCatalog } from "./types";

export const salesOrderTexts = {
  document: [
    { key: "title", role: "heading", default: "Sales Order" },
    { key: "documentNumber", role: "field", default: "{order.number}" },
    ...FOOTER_TEXTS
  ],
  parties: [
    { key: "customer", role: "heading", default: "Customer" },
    ...addressTexts("customer"),
    { key: "taxId", role: "field", default: "Tax ID: {customer.taxId}" },
    { key: "vat", role: "field", default: "VAT: {customer.vatNumber}" },
    { key: "eori", role: "field", default: "EORI: {customer.eori}" },
    { key: "orderDetails", role: "heading", default: "Order Details" },
    { key: "date", role: "field", default: "Date: {order.date}" },
    {
      key: "customerRef",
      role: "field",
      default: "Customer Ref: {order.customerReference}"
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
    {
      key: "shipping",
      role: "field",
      default: "Shipping: {order.shippingMethod}"
    },
    {
      key: "shippingTerms",
      role: "field",
      default: "Shipping Terms: {order.shippingTerms}"
    },
    { key: "incoterm", role: "field", default: "Incoterm: {order.incoterm}" },
    { key: "billTo", role: "heading", default: "Bill To" },
    ...addressTexts("billTo"),
    { key: "shipTo", role: "heading", default: "Ship To" },
    ...addressTexts("shipTo")
  ],
  notes: [
    { key: "notes", role: "heading", default: "Notes" },
    { key: "none", role: "text", default: "None" }
  ],
  lineItems: [
    { key: "description", role: "text", default: "Description" },
    cell("descriptionCell", "{line.description}", "description", "line"),
    cell("detailsCell", "{line.details}", "description", "line"),
    // Prints on a delivery schedule's lines only.
    cell(
      "deliveryCell",
      "Delivery {line.deliveryNumber} of {line.deliveryCount} · {line.promisedDate}",
      "description",
      "line"
    ),
    { key: "qty", role: "column", default: "Qty" },
    cell("qtyCell", "{line.quantity} {line.unit}", "qty", "line"),
    { key: "unitPrice", role: "column", default: "Unit Price" },
    cell("unitPriceCell", "{line.unitPrice}", "unitPrice", "line"),
    { key: "total", role: "column", default: "Total" },
    cell("totalCell", "{line.total}", "total", "line"),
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
    cell("taxValue", "{line.taxAmount}", "tax", "line")
  ],
  summary: [
    { key: "subtotal", role: "text", default: "Subtotal ({order.currency})" },
    valueOf("subtotalValue", "{order.subtotal}", "subtotal"),
    { key: "addOns", role: "text", default: "Add-Ons ({order.currency})" },
    valueOf("addOnsValue", "{order.addOns}", "addOns"),
    { key: "shipping", role: "text", default: "Shipping ({order.currency})" },
    valueOf("shippingValue", "{order.shipping}", "shipping"),
    { key: "taxValue", role: "value", default: "{order.tax}" },
    {
      key: "taxComponent",
      role: "text",
      default: "{tax.name} {tax.rate} on {tax.base} ({order.currency})",
      row: "tax"
    },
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

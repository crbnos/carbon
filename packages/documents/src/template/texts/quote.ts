// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { addressTexts, cell, FOOTER_TEXTS, valueOf } from "./shared";
import type { DocumentTextCatalog } from "./types";

export const quoteTexts = {
  document: [
    { key: "title", role: "heading", default: "Quote" },
    { key: "documentNumber", role: "field", default: "{quote.number}" },
    ...FOOTER_TEXTS
  ],
  parties: [
    { key: "to", role: "heading", default: "To" },
    ...addressTexts("customer"),
    { key: "taxId", role: "field", default: "Tax ID: {customer.taxId}" },
    { key: "vat", role: "field", default: "VAT: {customer.vatNumber}" },
    { key: "eori", role: "field", default: "EORI: {customer.eori}" },
    {
      key: "contact",
      role: "field",
      default: "Contact: {customer.contactName}"
    },
    { key: "email", role: "field", default: "Email: {customer.contactEmail}" },
    { key: "quoteDetails", role: "heading", default: "Quote Details" },
    { key: "date", role: "field", default: "Date: {quote.date}" },
    {
      key: "expires",
      role: "field",
      default: "Expires: {quote.expirationDate}"
    },
    {
      key: "reference",
      role: "field",
      default: "Reference: {quote.customerReference}"
    },
    {
      key: "maxLeadTime",
      role: "field",
      default: "Max Lead Time: {quote.maxLeadTime}"
    },
    {
      key: "paymentTerms",
      role: "field",
      default: "Payment Terms: {quote.paymentTerms}"
    },
    { key: "incoterm", role: "field", default: "Incoterm: {quote.incoterm}" }
  ],
  notes: [
    { key: "notes", role: "heading", default: "Notes" },
    { key: "none", role: "text", default: "None" }
  ],
  // Three sorts of row: `line` prints once per line, `price` once per quantity
  // of a line, `charge` once per additional charge of a quantity.
  lineItems: [
    { key: "description", role: "text", default: "Description" },
    cell("descriptionCell", "{line.description}", "description", "line"),
    cell("detailsCell", "{line.details}", "description", "line"),
    { key: "qty", role: "column", default: "Qty" },
    cell("qtyCell", "{price.quantity} EA", "qty", "price"),
    { key: "unitPrice", role: "column", default: "Unit Price" },
    cell("unitPriceCell", "{price.unitPrice}", "unitPrice", "price"),
    // "Tax & Fees" is both a column header and the heading of a line's
    // tax and fee rows, so each key carries its section.
    {
      key: "columnTaxAndFees",
      role: "column",
      default: "Tax & Fees",
      section: "column"
    },
    cell(
      "columnTaxAndFeesCell",
      "{price.taxAndFees}",
      "columnTaxAndFees",
      "price"
    ),
    { key: "leadTime", role: "column", default: "Lead Time" },
    cell("leadTimeCell", "{price.leadTime}", "leadTime", "price"),
    { key: "total", role: "column", default: "Total" },
    cell("totalCell", "{price.total}", "total", "price"),
    {
      key: "lineTaxAndFees",
      role: "text",
      default: "Tax & Fees",
      section: "lineDetail"
    },
    { key: "shipping", role: "text", default: "- Shipping" },
    cell("shippingValue", "{price.shipping}", "shipping", "price"),
    {
      key: "charge",
      role: "text",
      default: "- {charge.description}",
      row: "charge"
    },
    cell("chargeValue", "{charge.amount}", "charge", "charge"),
    {
      key: "tax",
      role: "text",
      default: "- Tax ({price.taxPercent})",
      row: "price"
    },
    cell("taxValue", "{price.tax}", "tax", "price")
  ],
  summary: [
    { key: "subtotal", role: "text", default: "Subtotal ({quote.currency})" },
    valueOf("subtotalValue", "{quote.subtotal}", "subtotal"),
    { key: "shipping", role: "text", default: "Shipping ({quote.currency})" },
    valueOf("shippingValue", "{quote.shipping}", "shipping"),
    { key: "fees", role: "text", default: "Fees ({quote.currency})" },
    valueOf("feesValue", "{quote.fees}", "fees"),
    { key: "taxValue", role: "value", default: "{quote.tax}" },
    {
      key: "taxComponent",
      role: "text",
      default: "{tax.name} {tax.rate} on {tax.base} ({quote.currency})",
      row: "tax"
    },
    { key: "total", role: "text", default: "Total ({quote.currency})" },
    valueOf("totalValue", "{quote.total}", "total")
  ],
  terms: [
    {
      key: "termsAndConditions",
      role: "heading",
      default: "Terms & Conditions"
    }
  ]
} as const satisfies DocumentTextCatalog;

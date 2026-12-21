// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cell, FOOTER_TEXTS, valueOf } from "./shared";
import type { DocumentTextCatalog } from "./types";

export const purchasingRfqTexts = {
  document: [
    { key: "title", role: "heading", default: "Request for Quote" },
    ...FOOTER_TEXTS
  ],
  parties: [
    { key: "date", role: "field", default: "Date" },
    valueOf("dateValue", "{rfq.date}", "date"),
    { key: "reference", role: "field", default: "Reference" },
    valueOf("referenceValue", "{rfq.number}", "reference"),
    { key: "quotationDue", role: "field", default: "Quotation due" },
    valueOf("quotationDueValue", "{rfq.dueDate}", "quotationDue"),
    { key: "dearSupplier", role: "text", default: "Dear Supplier," },
    // The invitation sentence is printed as: invitation, a space and `by`, then
    // `quotingReference`, then the full stop. `by` and `quotingReference` print
    // only when their value is filled in.
    {
      key: "invitation",
      role: "text",
      default:
        "We invite you to quote for the items listed below. Please send your quotation in your usual format"
    },
    { key: "by", role: "text", default: "by {rfq.dueDate}" },
    {
      key: "quotingReference",
      role: "text",
      default: ", quoting reference {rfq.number}"
    },
    { key: "invitationEnd", role: "text", default: "." },
    {
      key: "yourQuotationShouldInclude",
      role: "text",
      default: "Your quotation should include:"
    },
    {
      key: "includes1",
      role: "text",
      default: "a unit price for each quantity, in the unit of measure shown"
    },
    {
      key: "includes2",
      role: "text",
      default: "your lead time from receipt of order"
    },
    {
      key: "includes3",
      role: "text",
      default: "how long your prices remain valid"
    },
    {
      key: "includes4",
      role: "text",
      default: "freight and delivery terms to the address below"
    },
    { key: "deliverTo", role: "heading", default: "Deliver to" },
    { key: "deliverToName", role: "field", default: "{company.name}" },
    {
      key: "deliverToAddressLine1",
      role: "field",
      default: "{deliverTo.addressLine1}"
    },
    {
      key: "deliverToAddressLine2",
      role: "field",
      default: "{deliverTo.addressLine2}"
    },
    {
      key: "deliverToCity",
      role: "field",
      default: "{deliverTo.cityStatePostal}"
    },
    { key: "deliverToCountry", role: "field", default: "{deliverTo.country}" },
    {
      key: "sendYourQuotationTo",
      role: "heading",
      default: "Send your quotation to"
    },
    { key: "sendToName", role: "field", default: "{contact.name}" },
    { key: "sendToEmail", role: "field", default: "{contact.email}" }
  ],
  lineItems: [
    { key: "number", role: "column", default: "#" },
    cell("numberCell", "{line.number}", "number", "line"),
    { key: "item", role: "text", default: "Item" },
    cell("itemCell", "{line.item}", "item", "line"),
    cell("descriptionCell", "{line.description}", "item", "line"),
    { key: "quantity", role: "column", default: "Quantity" },
    cell("quantityCell", "{line.quantity}", "quantity", "line"),
    { key: "unit", role: "column", default: "Unit" },
    cell("unitCell", "{line.unit}", "unit", "line")
  ],
  notes: [
    { key: "notes", role: "heading", default: "Notes" },
    {
      key: "thankYou",
      role: "text",
      default: "Thank you. We look forward to receiving your quotation."
    },
    { key: "sincerely", role: "text", default: "Sincerely," },
    { key: "contactName", role: "field", default: "{contact.name}" },
    { key: "companyName", role: "field", default: "{company.name}" },
    { key: "contactEmail", role: "field", default: "{contact.email}" }
  ],
  terms: [
    {
      key: "termsAndConditions",
      role: "heading",
      default: "Terms and Conditions"
    }
  ]
} as const satisfies DocumentTextCatalog;

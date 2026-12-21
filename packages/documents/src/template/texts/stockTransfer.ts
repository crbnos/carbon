// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cell, FOOTER_TEXTS, valueOf } from "./shared";
import type { DocumentTextCatalog } from "./types";

export const stockTransferTexts = {
  document: [
    { key: "title", role: "heading", default: "Stock Transfer" },
    { key: "documentNumber", role: "field", default: "{transfer.number}" },
    ...FOOTER_TEXTS
  ],
  // The summary box prints ":" after each transfer label itself.
  details: [
    { key: "companyName", role: "field", default: "{company.name}" },
    {
      key: "companyAddressLine1",
      role: "field",
      default: "{company.addressLine1}"
    },
    {
      key: "companyAddressLine2",
      role: "field",
      default: "{company.addressLine2}"
    },
    { key: "companyCity", role: "field", default: "{company.city}" },
    {
      key: "companyStatePostal",
      role: "field",
      default: "{company.statePostal}"
    },
    { key: "phone", role: "field", default: "Phone: {company.phone}" },
    { key: "email", role: "field", default: "Email: {company.email}" },
    { key: "website", role: "field", default: "Website: {company.website}" },
    { key: "date", role: "field", default: "Date" },
    valueOf("dateValue", "{transfer.date}", "date"),
    { key: "stockTransfer", role: "field", default: "Stock Transfer" },
    valueOf("stockTransferValue", "{transfer.number}", "stockTransfer"),
    { key: "location", role: "field", default: "Location" },
    valueOf("locationValue", "{transfer.location}", "location"),
    { key: "assignee", role: "field", default: "Assignee" },
    valueOf("assigneeValue", "{transfer.assignee}", "assignee")
  ],
  lineItems: [
    { key: "description", role: "text", default: "Description" },
    cell("descriptionCell", "{line.description}", "description", "line"),
    cell("itemIdCell", "{line.itemId}", "description", "line"),
    { key: "transfer", role: "column", default: "Transfer" },
    cell("transferCell", "{line.from} → {line.to}", "transfer", "line"),
    { key: "qty", role: "column", default: "Qty" },
    cell("qtyCell", "{line.quantity} {line.unit}", "qty", "line"),
    { key: "pick", role: "column", default: "Pick" },
    // Printed for a line with no storage unit on one side.
    { key: "any", role: "text", default: "Any" }
  ]
} as const satisfies DocumentTextCatalog;

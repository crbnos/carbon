// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cell, FOOTER_TEXTS, valueOf } from "./shared";
import type { DocumentTextCatalog } from "./types";

export const serviceJobEstimateTexts = {
  document: [
    { key: "title", role: "heading", default: "Estimate" },
    { key: "documentNumber", role: "field", default: "{estimate.number}" },
    ...FOOTER_TEXTS
  ],
  parties: [
    { key: "customer", role: "heading", default: "Customer" },
    { key: "customerName", role: "field", default: "{customer.name}" },
    { key: "siteName", role: "field", default: "{site.name}" },
    { key: "siteAddress", role: "field", default: "{site.address}" },
    { key: "unit", role: "heading", default: "Unit" },
    { key: "item", role: "field", default: "{item.name}" },
    { key: "serial", role: "field", default: "Serial {item.serial}" },
    { key: "warranty", role: "heading", default: "Warranty" },
    { key: "labor", role: "field", default: "Labor:" },
    valueOf("laborValue", "{warranty.labor}", "labor"),
    { key: "parts", role: "field", default: "Parts:" },
    valueOf("partsValue", "{warranty.parts}", "parts"),
    // Printed in place of a warranty the unit does not have.
    { key: "none", role: "text", default: "None" },
    { key: "date", role: "heading", default: "Date" },
    valueOf("dateValue", "{estimate.date}", "date")
  ],
  // A Labor line's quantity is hours and its price is per hour.
  lineItems: [
    { key: "work", role: "text", default: "Work" },
    cell("workCell", "{line.description}", "work", "line"),
    { key: "quantity", role: "column", default: "Quantity" },
    cell("quantityCell", "{line.quantity}", "quantity", "line"),
    cell("laborQuantityCell", "{line.quantity} h", "quantity", "line"),
    { key: "unitPrice", role: "column", default: "Unit Price" },
    cell("unitPriceCell", "{line.unitPrice}", "unitPrice", "line"),
    cell("laborUnitPriceCell", "{line.unitPrice} / h", "unitPrice", "line"),
    { key: "amount", role: "column", default: "Amount" },
    cell("amountCell", "{line.total}", "amount", "line")
  ],
  summary: [
    { key: "total", role: "text", default: "Total" },
    valueOf("totalValue", "{estimate.total}", "total")
  ],
  notes: [
    {
      key: "notAnInvoice",
      role: "text",
      default: "An estimate, not an invoice. The invoice bills the work done."
    }
  ]
} as const satisfies DocumentTextCatalog;

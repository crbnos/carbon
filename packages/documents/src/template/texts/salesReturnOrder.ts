// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { addressTexts, cell, FOOTER_TEXTS, valueOf } from "./shared";
import type { DocumentTextCatalog } from "./types";

export const salesReturnOrderTexts = {
  document: [
    {
      key: "title",
      role: "heading",
      default: "Return Merchandise Authorization"
    },
    { key: "documentNumber", role: "field", default: "{order.number}" },
    ...FOOTER_TEXTS
  ],
  parties: [
    { key: "customer", role: "heading", default: "Customer" },
    ...addressTexts("customer"),
    { key: "returnDetails", role: "heading", default: "Return Details" },
    { key: "rmaNumber", role: "field", default: "RMA Number: {order.number}" },
    { key: "date", role: "field", default: "Date: {order.date}" },
    {
      key: "expires",
      role: "field",
      default: "Expires: {order.expirationDate}"
    },
    {
      key: "customerRef",
      role: "field",
      default: "Customer Ref: {order.customerReference}"
    },
    { key: "returnTo", role: "heading", default: "Return To" },
    ...addressTexts("returnTo")
  ],
  notes: [
    { key: "notes", role: "heading", default: "Notes" },
    { key: "none", role: "text", default: "None" }
  ],
  lineItems: [
    { key: "number", role: "column", default: "#" },
    cell("numberCell", "{line.number}", "number", "line"),
    { key: "item", role: "text", default: "Item" },
    cell("itemCell", "{line.itemId}", "item", "line"),
    cell("itemNameCell", "{line.itemName}", "item", "line"),
    { key: "qtyAuthorized", role: "column", default: "Qty Authorized" },
    cell(
      "qtyAuthorizedCell",
      "{line.quantity} {line.unit}",
      "qtyAuthorized",
      "line"
    ),
    { key: "unitPrice", role: "column", default: "Unit Price" },
    cell("unitPriceCell", "{line.unitPrice}", "unitPrice", "line"),
    { key: "reason", role: "column", default: "Reason" },
    cell("reasonCell", "{line.reason}", "reason", "line"),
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

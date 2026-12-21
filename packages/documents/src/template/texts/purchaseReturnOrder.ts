// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { addressTexts, cell, FOOTER_TEXTS, valueOf } from "./shared";
import type { DocumentTextCatalog } from "./types";

export const purchaseReturnOrderTexts = {
  document: [
    { key: "title", role: "heading", default: "Return to Supplier" },
    { key: "documentNumber", role: "field", default: "{order.number}" },
    // The supplier's RMA number under the document id.
    {
      key: "supplierRmaNumber",
      role: "field",
      default: "Supplier RMA #: {order.supplierReference}"
    },
    ...FOOTER_TEXTS
  ],
  parties: [
    { key: "returnTo", role: "heading", default: "Return To" },
    ...addressTexts("supplier"),
    { key: "returnDetails", role: "heading", default: "Return Details" },
    {
      key: "returnNumber",
      role: "field",
      default: "Return Number: {order.number}"
    },
    {
      key: "supplierRmaNumber",
      role: "field",
      default: "Supplier RMA #: {order.supplierReference}"
    },
    { key: "date", role: "field", default: "Date: {order.date}" },
    {
      key: "expires",
      role: "field",
      default: "Expires: {order.expirationDate}"
    },
    { key: "shipFrom", role: "heading", default: "Ship From" },
    ...addressTexts("shipFrom")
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

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { addressTexts, cell, FOOTER_TEXTS } from "./shared";
import type { DocumentTextCatalog } from "./types";

export const packingSlipTexts = {
  document: [
    { key: "title", role: "heading", default: "Packing Slip" },
    { key: "documentNumber", role: "field", default: "{shipment.number}" },
    // The title of a rental shipment's slip.
    { key: "rentalTitle", role: "heading", default: "Delivery Ticket" },
    // The title of a contract delivery's slip.
    {
      key: "receivingReportTitle",
      role: "heading",
      default: "Receiving Report"
    },
    ...FOOTER_TEXTS
  ],
  parties: [
    { key: "shipTo", role: "heading", default: "Ship To" },
    ...addressTexts("customer"),
    { key: "shipmentDetails", role: "heading", default: "Shipment Details" },
    { key: "date", role: "field", default: "Date: {shipment.date}" },
    {
      key: "sourceDocument",
      role: "field",
      default: "{shipment.sourceDocument}: {shipment.sourceDocumentId}"
    },
    {
      key: "customerPoNumber",
      role: "field",
      default: "Customer PO #: {shipment.customerReference}"
    },
    // The same reference on a Receiving Report.
    {
      key: "contractNumber",
      role: "field",
      default: "Contract No.: {shipment.customerReference}"
    },
    {
      key: "tracking",
      role: "field",
      default: "Tracking: {shipment.trackingNumber}"
    },
    // Prints only on a slip that lists a dangerous good.
    {
      key: "emergencyPhone",
      role: "field",
      default: "Emergency Phone: {shipment.emergencyPhone}"
    }
  ],
  details: [
    { key: "shipping", role: "heading", default: "Shipping" },
    { key: "method", role: "field", default: "Method: {shipment.method}" },
    { key: "payment", role: "heading", default: "Payment" },
    { key: "terms", role: "field", default: "Terms: {shipment.paymentTerm}" }
  ],
  lineItems: [
    { key: "description", role: "text", default: "Description" },
    cell("itemCell", "{line.item}", "description", "line"),
    cell("descriptionCell", "{line.description}", "description", "line"),
    cell("dangerousGoodsCell", "{line.dangerousGoods}", "description", "line"),
    { key: "qty", role: "column", default: "Qty" },
    cell(
      "qtyCell",
      "{line.shippedQuantity} / {line.orderQuantity} {line.unit}",
      "qty",
      "line"
    ),
    { key: "serialBatch", role: "column", default: "Serial/Batch" },
    cell("serialBatchCell", "{line.serialBatch}", "serialBatch", "line"),
    // Printed under each batch that has an expiry date.
    cell(
      "serialBatchExpiryCell",
      "Exp. {line.expirationDate}",
      "serialBatch",
      "line"
    ),
    // A rental shipment lists its units in a table of its own.
    {
      key: "rentalDescription",
      role: "text",
      default: "Description",
      section: "rental"
    },
    cell("rentalNameCell", "{unit.name}", "rentalDescription", "unit"),
    cell("rentalAssetCell", "{unit.assetId}", "rentalDescription", "unit"),
    { key: "rentalQty", role: "column", default: "Qty", section: "rental" },
    cell("rentalQtyCell", "{unit.quantity}", "rentalQty", "unit"),
    { key: "serial", role: "column", default: "Serial" },
    cell("serialCell", "{unit.serial}", "serial", "unit")
  ],
  notes: [{ key: "notes", role: "heading", default: "Notes" }],
  terms: [
    {
      key: "standardTermsAndConditions",
      role: "heading",
      default: "Standard Terms & Conditions"
    }
  ]
} as const satisfies DocumentTextCatalog;

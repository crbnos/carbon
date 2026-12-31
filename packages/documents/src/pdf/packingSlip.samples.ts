// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { DEFAULT_DOCUMENT_FORMATS } from "../utils/formats";

/** Sample data for previewing the Packing Slip template. Cast `any`. */
export const SAMPLE_PACKING_SLIP = {
  company: {
    id: "sample",
    name: "Acme Manufacturing Co.",
    countryCode: "US",
    city: "Detroit",
    taxId: null,
    logoLight: null,
    logoLightIcon: null
  },
  customer: { name: "Globex Corporation" },
  customerReference: "PO-88421",
  sourceDocument: "Sales Order",
  sourceDocumentId: "SO-001042",
  shipment: {
    shipmentId: "SHP-001042",
    postingDate: "2026-06-05",
    trackingNumber: "1Z999AA10123456784",
    externalNotes: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Handle with care." }]
        }
      ]
    }
  },
  shipmentLines: [
    {
      id: "line-1",
      itemId: "item_widget_100",
      itemReadableId: "WIDGET-100",
      customerPartId: "C-100",
      customerPartRevision: "3",
      partNumberDisplay: "Ours First",
      description: "Precision Widget, anodized",
      shippedQuantity: 10,
      orderQuantity: 10,
      unitOfMeasure: "EA"
    },
    {
      id: "line-2",
      itemReadableId: "BRACKET-22",
      description: "Mounting Bracket",
      shippedQuantity: 4,
      orderQuantity: 4,
      unitOfMeasure: "EA"
    }
  ],
  shippingAddress: {
    addressLine1: "500 Commerce Blvd",
    city: "Chicago",
    stateProvince: "IL",
    postalCode: "60601",
    countryCode: "US"
  },
  paymentTerm: { id: "net30", name: "Net 30" },
  shippingMethod: { id: "ground", name: "Ground" },
  terms: {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [{ type: "text", text: "Goods received in good condition." }]
      }
    ]
  },
  // One serial on the first line, so the Serial/Batch column prints.
  trackedEntitiesByLine: {
    "line-1": [
      {
        id: "te_widget_0001",
        serialBatch: "SN-WIDGET-0001",
        expirationDate: "2027-01-10"
      }
    ]
  },
  itemFacts: {
    item_widget_100: {
      shelfLifeType: "Fixed Shelf Life",
      customFields: { demofield01: "Keep dry" }
    }
  },
  // One line is a dangerous good, so the preview shows its description and
  // the emergency telephone.
  dangerousGoods: {
    "line-2": {
      unNumber: "UN1263",
      properShippingName: "Paint",
      technicalName: null,
      hazardClass: "3",
      compatibilityGroup: null,
      subsidiaryHazards: [],
      packingGroup: "II",
      limitedQuantity: false,
      marinePollutant: false
    }
  },
  emergencyPhone: "+1 800 555 0199",
  thumbnails: {},
  formats: DEFAULT_DOCUMENT_FORMATS
} as any;

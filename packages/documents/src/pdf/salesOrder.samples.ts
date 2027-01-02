// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { DEFAULT_DOCUMENT_FORMATS } from "../utils/formats";
import { SAMPLE_TAX_CODE } from "./samples";

/**
 * Sample data for previewing the Sales Order template. Cast to `any` — it only
 * needs the fields the blocks read.
 */
export const SAMPLE_SALES_ORDER = {
  company: {
    id: "sample",
    name: "Acme Manufacturing Co.",
    addressLine1: "1 Industrial Way",
    addressLine2: null,
    city: "Detroit",
    stateProvince: "MI",
    postalCode: "48201",
    countryCode: "US",
    baseCurrencyCode: "USD",
    logoLight: null,
    logoLightIcon: null,
    logoWatermark: null,
    eori: null,
    registrationNumber: null
  },
  salesOrder: {
    salesOrderId: "SO-001042",
    currencyCode: "USD",
    exchangeRate: 1,
    orderDate: "2026-06-01",
    receiptRequestedDate: "2026-06-20",
    customerReference: "PO-88421",
    paymentTermId: "net30",
    shippingMethodId: "ground",
    shippingCost: 0,
    externalNotes: {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Thank you for your business." }]
        }
      ]
    }
  },
  salesOrderLines: [
    {
      id: "line-1",
      salesOrderLineType: "Part",
      itemReadableId: "WIDGET-100",
      // The line's own copy of the customer part, not the live cross-reference.
      customerPartId: "C-100",
      customerPartRevision: "3",
      customerPartIdFromCustomer: null,
      customerPartRevisionFromCustomer: null,
      partNumberDisplay: "Ours First",
      description: "Precision Widget, anodized",
      saleQuantity: 10,
      unitOfMeasureCode: "EA",
      convertedUnitPrice: 24.5,
      convertedAddOnCost: 0,
      convertedNonTaxableAddOnCost: 0,
      convertedShippingCost: 0,
      taxPercent: 0.06,
      taxCodeId: SAMPLE_TAX_CODE.id,
      externalNotes: {}
    },
    {
      id: "line-2",
      salesOrderLineType: "Part",
      itemReadableId: "BRACKET-22",
      description: "Mounting Bracket",
      // Two deliveries of one delivery schedule.
      deliveryScheduleId: "schedule-1",
      promisedDate: "2026-07-15",
      sortOrder: 2,
      saleQuantity: 2,
      unitOfMeasureCode: "EA",
      convertedUnitPrice: 12,
      convertedAddOnCost: 5,
      convertedNonTaxableAddOnCost: 0,
      convertedShippingCost: 0,
      taxPercent: 0.06,
      taxCodeId: SAMPLE_TAX_CODE.id,
      externalNotes: {}
    },
    {
      id: "line-3",
      salesOrderLineType: "Part",
      itemReadableId: "BRACKET-22",
      description: "Mounting Bracket",
      deliveryScheduleId: "schedule-1",
      promisedDate: "2026-08-15",
      sortOrder: 3,
      saleQuantity: 2,
      unitOfMeasureCode: "EA",
      convertedUnitPrice: 12,
      convertedAddOnCost: 0,
      convertedNonTaxableAddOnCost: 0,
      convertedShippingCost: 0,
      taxPercent: 0.06,
      taxCodeId: SAMPLE_TAX_CODE.id,
      externalNotes: {}
    }
  ],
  salesOrderLocations: {
    customerName: "Globex Corporation",
    customerAddressLine1: "500 Commerce Blvd",
    customerCity: "Chicago",
    customerStateProvince: "IL",
    customerPostalCode: "60601",
    customerCountryName: "United States",
    // A separate bill-to customer, and a drop-ship address unlike the customer's.
    paymentCustomerName: "Globex Holdings",
    paymentAddressLine1: "200 Finance Plaza",
    paymentAddressLine2: "Suite 400",
    paymentCity: "Chicago",
    paymentStateProvince: "IL",
    paymentPostalCode: "60603",
    paymentCountryName: "United States",
    shipToCustomerName: "Globex Corporation",
    shipToAddressLine1: "88 Harbor Road",
    shipToAddressLine2: "Dock 3",
    shipToCity: "Springfield",
    shipToStateProvince: "IL",
    shipToPostalCode: "62701",
    shipToCountryName: "United States"
  },
  paymentTerms: [{ id: "net30", name: "Net 30" }],
  shippingMethods: [{ id: "ground", name: "Ground" }],
  terms: {
    type: "doc",
    content: [
      {
        type: "paragraph",
        content: [
          {
            type: "text",
            text: "Payment due within 30 days. Late payments accrue 1.5% monthly interest."
          }
        ]
      }
    ]
  },
  taxCodes: [SAMPLE_TAX_CODE],
  taxDate: "2026-06-01",
  formats: DEFAULT_DOCUMENT_FORMATS
} as any;

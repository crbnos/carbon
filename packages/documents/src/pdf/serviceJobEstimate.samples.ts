// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { DEFAULT_DOCUMENT_FORMATS } from "../utils/formats";

/**
 * Sample data for previewing the Service Estimate template. Cast `any`. The
 * estimate's values arrive formatted, as the ERP renderer formats them.
 */
export const SAMPLE_SERVICE_JOB_ESTIMATE = {
  company: {
    id: "sample",
    name: "Acme Manufacturing Co.",
    addressLine1: "1 Industrial Way",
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
  estimate: {
    serviceJobId: "SJ-000318",
    date: "Jun 1, 2026",
    customerName: "Northwind Plant Services",
    siteName: "Riverside Plant",
    siteAddress: "200 River Rd, Toledo, OH, 43604",
    itemName: "PUMP-200.A Centrifugal Pump",
    serial: "SN-4471",
    laborWarranty: "Dec 31, 2026",
    // No parts warranty: the estimate prints "None".
    partsWarranty: null,
    lines: [
      {
        id: "line-1",
        description: "Diagnose and replace the shaft seal",
        quantity: "2.5",
        unitPrice: "$95.00",
        amount: "$237.50",
        isLabor: true
      },
      {
        id: "line-2",
        description: "SEAL-40 Mechanical seal",
        quantity: "1",
        unitPrice: "$42.00",
        amount: "$42.00",
        isLabor: false
      }
    ],
    total: "$279.50"
  },
  formats: DEFAULT_DOCUMENT_FORMATS
};

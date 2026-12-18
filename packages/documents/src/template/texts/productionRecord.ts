// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { FOOTER_TEXTS } from "./shared";
import type { DocumentTextCatalog } from "./types";

export const productionRecordTexts = {
  document: [
    { key: "title", kind: "heading", default: "Production Record" },
    ...FOOTER_TEXTS
  ],
  recordIdentification: [
    { key: "company", kind: "text", default: "Company" },
    { key: "address", kind: "text", default: "Address" },
    { key: "taxId", kind: "text", default: "Tax ID" },
    { key: "vatNumber", kind: "text", default: "VAT Number" },
    { key: "job", kind: "text", default: "Job" },
    { key: "item", kind: "text", default: "Item" },
    { key: "quantity", kind: "text", default: "Quantity" },
    { key: "location", kind: "text", default: "Location" },
    { key: "startDate", kind: "text", default: "Start Date" },
    { key: "endDate", kind: "text", default: "End Date" },
    { key: "duration", kind: "text", default: "Duration" },
    // The unit after the duration's number, which prints from the record.
    { key: "day", kind: "text", default: "day" },
    { key: "days", kind: "text", default: "days" },
    { key: "correctionReason", kind: "heading", default: "Correction reason" },
    // The words around the replacing version's number and date, which print
    // from the record. A blank one prints its default: the notice always shows.
    { key: "supersededBy", kind: "text", default: "Superseded by version" },
    { key: "supersededOn", kind: "text", default: "on" },
    // A Superseded version whose replacement is not known.
    { key: "supersededNoticeUndated", kind: "text", default: "Superseded" }
  ],
  recordMaterials: [
    { key: "heading", kind: "heading", default: "Materials" },
    { key: "item", kind: "text", default: "Item" },
    { key: "description", kind: "column", default: "Description" },
    { key: "batch", kind: "column", default: "Batch or Serial" },
    { key: "quantity", kind: "column", default: "Quantity" },
    { key: "unit", kind: "column", default: "Unit" },
    { key: "step", kind: "column", default: "Step" },
    { key: "nothing", kind: "text", default: "Nothing recorded." }
  ],
  recordSteps: [
    { key: "heading", kind: "heading", default: "Steps" },
    { key: "step", kind: "text", default: "Step" },
    { key: "date", kind: "column", default: "First Date" },
    { key: "people", kind: "column", default: "People" },
    { key: "equipment", kind: "column", default: "Equipment" },
    { key: "materials", kind: "column", default: "Materials" },
    { key: "nothing", kind: "text", default: "Nothing recorded." }
  ],
  recordScrap: [
    { key: "heading", kind: "heading", default: "Scrap" },
    { key: "item", kind: "text", default: "Item" },
    { key: "description", kind: "column", default: "Description" },
    { key: "batch", kind: "column", default: "Batch or Serial" },
    { key: "quantity", kind: "column", default: "Quantity" },
    { key: "unit", kind: "column", default: "Unit" },
    { key: "reason", kind: "column", default: "Reason" },
    { key: "step", kind: "column", default: "Step" },
    { key: "date", kind: "column", default: "Date" },
    { key: "nothing", kind: "text", default: "Nothing recorded." }
  ],
  recordOutput: [
    { key: "heading", kind: "heading", default: "Output" },
    { key: "item", kind: "text", default: "Item" },
    { key: "description", kind: "column", default: "Description" },
    { key: "batch", kind: "column", default: "Batch or Serial" },
    { key: "quantity", kind: "column", default: "Quantity" },
    { key: "unit", kind: "column", default: "Unit" },
    { key: "storageUnit", kind: "column", default: "Storage Unit" },
    { key: "date", kind: "column", default: "Date" },
    { key: "nothing", kind: "text", default: "Nothing recorded." }
  ],
  recordPurchases: [
    { key: "heading", kind: "heading", default: "Material Purchases" },
    { key: "item", kind: "text", default: "Item" },
    { key: "description", kind: "column", default: "Description" },
    { key: "batch", kind: "column", default: "Batch or Serial" },
    { key: "receipt", kind: "column", default: "Receipt" },
    { key: "purchaseOrder", kind: "column", default: "Purchase Order" },
    { key: "nothing", kind: "text", default: "Nothing recorded." }
  ],
  recordSignOff: [
    { key: "reviewedBy", kind: "heading", default: "Reviewed by" },
    { key: "confirmedBy", kind: "heading", default: "Confirmed by" }
  ]
} as const satisfies DocumentTextCatalog;

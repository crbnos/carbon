// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { FOOTER_TEXTS } from "./shared";
import type { DocumentTextCatalog } from "./types";

export const productionRecordTexts = {
  document: [
    { key: "title", role: "heading", default: "Production Record" },
    ...FOOTER_TEXTS
  ],
  recordIdentification: [
    { key: "company", role: "text", default: "Company" },
    { key: "address", role: "text", default: "Address" },
    { key: "taxId", role: "text", default: "Tax ID" },
    { key: "vatNumber", role: "text", default: "VAT Number" },
    { key: "job", role: "text", default: "Job" },
    { key: "item", role: "text", default: "Item" },
    { key: "quantity", role: "text", default: "Quantity" },
    { key: "location", role: "text", default: "Location" },
    { key: "startDate", role: "text", default: "Start Date" },
    { key: "endDate", role: "text", default: "End Date" },
    { key: "duration", role: "text", default: "Duration" },
    // The unit after the duration's number, which prints from the record.
    { key: "day", role: "text", default: "day" },
    { key: "days", role: "text", default: "days" },
    { key: "correctionReason", role: "heading", default: "Correction reason" },
    // The words around the replacing version's number and date, which print
    // from the record. A blank one prints its default: the notice always shows.
    { key: "supersededBy", role: "text", default: "Superseded by version" },
    { key: "supersededOn", role: "text", default: "on" },
    // A Superseded version whose replacement is not known.
    { key: "supersededNoticeUndated", role: "text", default: "Superseded" }
  ],
  recordMaterials: [
    { key: "heading", role: "heading", default: "Materials" },
    { key: "item", role: "text", default: "Item" },
    { key: "description", role: "column", default: "Description" },
    { key: "batch", role: "column", default: "Batch or Serial" },
    { key: "quantity", role: "column", default: "Quantity" },
    { key: "unit", role: "column", default: "Unit" },
    { key: "step", role: "column", default: "Step" },
    { key: "nothing", role: "text", default: "Nothing recorded." }
  ],
  recordSteps: [
    { key: "heading", role: "heading", default: "Steps" },
    { key: "step", role: "text", default: "Step" },
    { key: "date", role: "column", default: "First Date" },
    { key: "people", role: "column", default: "People" },
    { key: "equipment", role: "column", default: "Equipment" },
    { key: "materials", role: "column", default: "Materials" },
    { key: "nothing", role: "text", default: "Nothing recorded." }
  ],
  recordScrap: [
    { key: "heading", role: "heading", default: "Scrap" },
    { key: "item", role: "text", default: "Item" },
    { key: "description", role: "column", default: "Description" },
    { key: "batch", role: "column", default: "Batch or Serial" },
    { key: "quantity", role: "column", default: "Quantity" },
    { key: "unit", role: "column", default: "Unit" },
    { key: "reason", role: "column", default: "Reason" },
    { key: "step", role: "column", default: "Step" },
    { key: "date", role: "column", default: "Date" },
    { key: "nothing", role: "text", default: "Nothing recorded." }
  ],
  recordOutput: [
    { key: "heading", role: "heading", default: "Output" },
    { key: "item", role: "text", default: "Item" },
    { key: "description", role: "column", default: "Description" },
    { key: "batch", role: "column", default: "Batch or Serial" },
    { key: "quantity", role: "column", default: "Quantity" },
    { key: "unit", role: "column", default: "Unit" },
    { key: "storageUnit", role: "column", default: "Storage Unit" },
    { key: "date", role: "column", default: "Date" },
    { key: "nothing", role: "text", default: "Nothing recorded." }
  ],
  recordPurchases: [
    { key: "heading", role: "heading", default: "Material Purchases" },
    { key: "item", role: "text", default: "Item" },
    { key: "description", role: "column", default: "Description" },
    { key: "batch", role: "column", default: "Batch or Serial" },
    { key: "receipt", role: "column", default: "Receipt" },
    { key: "purchaseOrder", role: "column", default: "Purchase Order" },
    { key: "nothing", role: "text", default: "Nothing recorded." }
  ],
  recordSignOff: [
    { key: "reviewedBy", role: "heading", default: "Reviewed by" },
    { key: "confirmedBy", role: "heading", default: "Confirmed by" }
  ]
} as const satisfies DocumentTextCatalog;

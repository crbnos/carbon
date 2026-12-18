// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  DOCUMENT_EDIT_RECORDS,
  documentEditPermissions
} from "./settings.utils";

describe("documentEditPermissions", () => {
  it("asks Edit on the page that owns each document's record", () => {
    expect(documentEditPermissions).toEqual({
      purchaseOrder: { "purchasing.purchaseOrders": "Edit" },
      purchaseReturnOrder: { "purchasing.returns": "Edit" },
      purchasingRfq: { "purchasing.rfqs": "Edit" },
      quote: { "sales.quotes": "Edit" },
      salesOrder: { "sales.salesOrders": "Edit" },
      salesReturnOrder: { "sales.returns": "Edit" },
      salesInvoice: { "invoicing.salesInvoices": "Edit" },
      packingSlip: { "inventory.shipments": "Edit" },
      stockTransfer: { "inventory.stockTransfers": "Edit" },
      jobTraveler: { "production.jobs": "Edit" },
      issue: { "quality.issues": "Edit" },
      productionRecord: { "production.jobs": "Edit" },
      rentalAgreementInvoice: { "sales.rentalAgreements": "Edit" }
    });
  });

  it("keeps one production record edit per job, never locked", () => {
    const record = DOCUMENT_EDIT_RECORDS.productionRecord;
    expect(record).toMatchObject({
      table: "job",
      readableId: "jobId",
      notesColumn: null
    });
    for (const status of ["Completed", "Closed", "Cancelled", null]) {
      expect(record.isLocked(status)).toBe(false);
    }
  });

  // A finished agreement drafts no more invoices, so its edit changes nothing.
  it("locks a rental agreement's invoice edit once the agreement is Closed or Cancelled", () => {
    const record = DOCUMENT_EDIT_RECORDS.rentalAgreementInvoice;
    expect(record.isLocked("Draft")).toBe(false);
    expect(record.isLocked("Active")).toBe(false);
    expect(record.isLocked("Closed")).toBe(true);
    expect(record.isLocked("Cancelled")).toBe(true);
  });
});

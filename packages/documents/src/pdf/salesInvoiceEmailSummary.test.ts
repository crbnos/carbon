// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { resolveTemplate } from "../template";
import { salesInvoiceEmailSummary } from "./salesInvoiceEmailSummary";
import { SAMPLE_SALES_INVOICE } from "./samples";

const line = (id: string) => ({
  id,
  invoiceLineType: "Part",
  description: "Rental",
  quantity: 1,
  unitOfMeasureCode: "EA",
  convertedUnitPrice: 650,
  discountPercent: 0,
  convertedAddOnCost: 0,
  convertedNonTaxableAddOnCost: 0,
  convertedShippingCost: 0,
  taxPercent: 0.2
});

const props = {
  ...SAMPLE_SALES_INVOICE,
  salesInvoiceLines: [line("line-1"), line("line-2")],
  locale: "en-US"
};

describe("salesInvoiceEmailSummary", () => {
  it("sums 2 lines of 650.00 at 20% tax to a subtotal of 1,300.00, tax 260.00 and total 1,560.00", () => {
    const summary = salesInvoiceEmailSummary(props);
    expect({
      subtotal: summary.subtotal,
      discount: summary.discount,
      addOns: summary.addOns,
      shipping: summary.shipping,
      tax: summary.tax,
      total: summary.total
    }).toEqual({
      subtotal: "1,300.00",
      discount: "",
      addOns: "",
      shipping: "",
      tax: "260.00",
      total: "1,560.00"
    });
  });

  it("prints the due date a document edit changed", () => {
    const template = resolveTemplate("salesInvoice", null);
    const summary = salesInvoiceEmailSummary({
      ...props,
      template: {
        ...template,
        settings: {
          ...template.settings,
          valueEdits: { document: { "invoice.dateDue": "Jan 15, 2027" } }
        }
      }
    });
    expect(summary.dateDue).toBe("Jan 15, 2027");
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { render } from "react-email";
import { describe, expect, it } from "vitest";
import { salesInvoiceEmailSummary } from "../pdf/salesInvoiceEmailSummary";
import { SAMPLE_SALES_INVOICE } from "../pdf/samples";
import SalesInvoiceEmail from "./SalesInvoiceEmail";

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

describe("SalesInvoiceEmail", () => {
  it("labels each money row of a EUR invoice with EUR, as the PDF does", async () => {
    const summary = salesInvoiceEmailSummary({
      ...props,
      salesInvoice: { ...props.salesInvoice, currencyCode: "EUR" }
    });
    expect([summary.currency, summary.total]).toEqual(["EUR", "1,560.00"]);
    const text = await render(
      SalesInvoiceEmail({ companyName: "Acme Manufacturing", summary }),
      { plainText: true }
    );
    expect(text).toContain("Subtotal (EUR)");
    expect(text).toContain("Tax (EUR)");
    expect(text).toContain("Total (EUR)");
  });
});

// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  rampBillInvoiceNumber,
  rampBillMatchesInvoice
} from "../bill-identity";

describe("rampBillInvoiceNumber", () => {
  it("sends the supplier's reference, else Carbon's invoice number", () => {
    expect(
      rampBillInvoiceNumber({
        supplierReference: " INV-7 ",
        invoiceNumber: "APV-1"
      })
    ).toBe("INV-7");
    expect(
      rampBillInvoiceNumber({ supplierReference: null, invoiceNumber: "APV-1" })
    ).toBe("APV-1");
    expect(
      rampBillInvoiceNumber({ supplierReference: "  ", invoiceNumber: "APV-1" })
    ).toBe("APV-1");
  });
});

describe("rampBillMatchesInvoice", () => {
  const blank = { supplierReference: null, invoiceNumber: "APV-1" };

  it("matches a bill Carbon pushed without a supplier reference", () => {
    expect(rampBillMatchesInvoice(blank, "APV-1")).toBe(true);
  });

  it("matches a bill that began in Ramp, an empty number included", () => {
    expect(rampBillMatchesInvoice(blank, "")).toBe(true);
    expect(
      rampBillMatchesInvoice(
        { supplierReference: "INV-7", invoiceNumber: "APV-1" },
        "INV-7"
      )
    ).toBe(true);
  });

  it("refuses any other number", () => {
    expect(rampBillMatchesInvoice(blank, "APV-2")).toBe(false);
    expect(
      rampBillMatchesInvoice(
        { supplierReference: "INV-7", invoiceNumber: "APV-1" },
        "APV-1"
      )
    ).toBe(false);
  });
});

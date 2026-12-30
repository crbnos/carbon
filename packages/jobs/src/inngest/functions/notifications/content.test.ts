// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { formatDetailAmount, formatPurchaseInvoiceAmount } from "./content";

describe("formatDetailAmount", () => {
  it("uses configured decimals including zero before currency defaults", () => {
    expect(formatDetailAmount(12.345, "USD", 3)).toBe("$12.345");
    expect(formatDetailAmount(12.345, "USD", 0)).toBe("$12");
    expect(formatDetailAmount(12.345, "JPY")).toBe("¥12");
    expect(formatDetailAmount(12.345, "KWD")).toContain("12.345");
  });

  it("omits a missing amount and keeps the existing missing-code default", () => {
    expect(formatDetailAmount(null, "USD")).toBeNull();
    expect(formatDetailAmount(undefined, "USD")).toBeNull();
    expect(formatDetailAmount(0, null)).toBe("$0.00");
  });

  it("keeps precision and grouping without a symbol for a malformed code", () => {
    expect(formatDetailAmount(1234.5, "bad-code", 3)).toBe("1,234.500");
    expect(formatDetailAmount(1234.5, "bad-code")).toBe("1,234.50");
  });
});

describe("formatPurchaseInvoiceAmount", () => {
  // The invoice view returns a base total. At 1.25 USD per base unit,
  // 9.876 base units are 12.345 USD before settlement rounding.
  const invoice = {
    totalAmount: 9.876,
    exchangeRate: 1.25,
    currencyCode: "USD"
  };

  it("converts the base total at the invoice rate and rounds at the configured precision", () => {
    expect(formatPurchaseInvoiceAmount(invoice, 3)).toBe("$12.345");
    expect(formatPurchaseInvoiceAmount(invoice, 0)).toBe("$12");
  });

  it("defaults to the invoice currency's precision when it has no configuration", () => {
    expect(formatPurchaseInvoiceAmount(invoice, undefined)).toBe("$12.35");
  });

  it("omits the amount if the invoice lacks a total or a positive exchange rate", () => {
    expect(
      formatPurchaseInvoiceAmount({ ...invoice, totalAmount: null }, 3)
    ).toBeNull();
    expect(
      formatPurchaseInvoiceAmount({ ...invoice, exchangeRate: 0 }, 3)
    ).toBeNull();
  });
});

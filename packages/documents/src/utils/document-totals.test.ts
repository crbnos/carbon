// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  getLineTotal as getPurchaseOrderLineTotal,
  getTotal as getPurchaseOrderTotal
} from "./purchase-order";
import {
  getLineDiscount as getSalesInvoiceLineDiscount,
  getLineSubtotal as getSalesInvoiceLineSubtotal,
  getLineTaxableSubtotal as getSalesInvoiceLineTaxableSubtotal,
  getLineTotal as getSalesInvoiceLineTotal,
  getTaxTotal as getSalesInvoiceTaxTotal,
  getTotal as getSalesInvoiceTotal
} from "./sales-invoice";
import {
  getLineSubtotal as getSalesOrderLineSubtotal,
  getLineTaxableSubtotal as getSalesOrderLineTaxableSubtotal
} from "./sales-order";

describe("purchase order totals", () => {
  it("does not zero out a tax-only line (null price)", () => {
    const line = {
      purchaseQuantity: null,
      supplierUnitPrice: null,
      supplierShippingCost: null,
      supplierTaxAmount: 12.5
    } as never;
    expect(getPurchaseOrderLineTotal(line)).toBe(12.5);
  });

  it("sums line totals across lines, including shipping-only lines", () => {
    const lines = [
      {
        purchaseQuantity: 1,
        supplierUnitPrice: 1,
        supplierShippingCost: 5,
        supplierTaxAmount: 0.6
      },
      {
        purchaseQuantity: 1,
        supplierUnitPrice: 0,
        supplierShippingCost: 30,
        supplierTaxAmount: 0
      }
    ] as never[];
    expect(getPurchaseOrderTotal(lines as never)).toBeCloseTo(36.6);
  });
});

describe("sales order line subtotals", () => {
  it("does not zero out a shipping-only line", () => {
    const line = {
      saleQuantity: 1,
      convertedUnitPrice: 0,
      convertedShippingCost: 30
    } as never;
    expect(getSalesOrderLineSubtotal(line)).toBe(30);
    expect(getSalesOrderLineTaxableSubtotal(line)).toBe(30);
  });

  it("includes add-ons alongside price", () => {
    const line = {
      saleQuantity: 2,
      convertedUnitPrice: 10,
      convertedAddOnCost: 3,
      convertedNonTaxableAddOnCost: 2,
      convertedShippingCost: 5
    } as never;
    expect(getSalesOrderLineSubtotal(line)).toBe(30);
    expect(getSalesOrderLineTaxableSubtotal(line)).toBe(28);
  });
});

describe("sales invoice line subtotals", () => {
  it("discounts merchandise only and taxes the discounted amount", () => {
    const line = {
      quantity: 10,
      convertedUnitPrice: 40,
      discountPercent: 0.2,
      taxPercent: 0.1
    } as never;
    expect(getSalesInvoiceLineDiscount(line)).toBeCloseTo(80);
    expect(getSalesInvoiceLineSubtotal(line)).toBeCloseTo(320);
    expect(getSalesInvoiceLineTaxableSubtotal(line)).toBeCloseTo(320);
    expect(getSalesInvoiceLineTotal(line)).toBeCloseTo(352);
    expect(
      getSalesInvoiceTotal(
        [line],
        { exchangeRate: 1 } as never,
        { shippingCost: 0 } as never
      )
    ).toBeCloseTo(352);
  });

  it("never discounts add-ons or shipping", () => {
    const line = {
      quantity: 2,
      convertedUnitPrice: 10,
      discountPercent: 0.5,
      convertedAddOnCost: 3,
      convertedNonTaxableAddOnCost: 2,
      convertedShippingCost: 5
    } as never;
    expect(getSalesInvoiceLineSubtotal(line)).toBe(20);
    expect(getSalesInvoiceLineTaxableSubtotal(line)).toBe(18);
  });

  it("adds the tax on header shipping that the view's total tax carries", () => {
    // 100 at 20%, and header shipping of 10 taxed at the line's rate: the
    // view's base tax is 22; at a rate of 2 that is 44 in document currency.
    const line = {
      quantity: 1,
      convertedUnitPrice: 200,
      taxPercent: 0.2
    } as never;
    const invoice = { exchangeRate: 2, totalTax: 22 } as never;
    expect(getSalesInvoiceTaxTotal([line], invoice)).toBeCloseTo(44);
    expect(
      getSalesInvoiceTotal([line], invoice, { shippingCost: 10 } as never)
    ).toBeCloseTo(200 + 44 + 20);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import { round } from "@carbon/database/precision";

type Tables = Database["public"]["Tables"];

export type SharedSupplierQuote = Pick<
  Tables["supplierQuote"]["Row"],
  "supplierQuoteId" | "status" | "expirationDate" | "currencyCode"
>;

export type SharedSupplierQuoteLine = Pick<
  Database["public"]["Views"]["supplierQuoteLines"]["Row"],
  | "id"
  | "itemReadableId"
  | "description"
  | "supplierQuoteLineType"
  | "quantity"
  | "purchaseUnitOfMeasureCode"
  | "inventoryUnitOfMeasureCode"
  | "externalNotes"
>;

export type SharedSupplierQuoteLinePrice = Pick<
  Tables["supplierQuoteLinePrice"]["Row"],
  | "supplierQuoteLineId"
  | "quantity"
  | "supplierUnitPrice"
  | "leadTime"
  | "supplierShippingCost"
  | "supplierTaxAmount"
>;

export type SharedQuoteCompany = Pick<
  Tables["company"]["Row"],
  "name" | "logoLight" | "logoDark"
>;

/**
 * What a supplier quote's share link sends the logged-out supplier: only the
 * fields the page shows or posts back. Internal notes, item costs, accounts,
 * base-currency prices and the company's registration details stay on the server.
 */
export function supplierQuoteForSupplier({
  quote,
  company,
  lines,
  prices
}: {
  quote: SharedSupplierQuote;
  company: SharedQuoteCompany | null;
  lines: SharedSupplierQuoteLine[];
  prices: SharedSupplierQuoteLinePrice[];
}): {
  quote: SharedSupplierQuote;
  company: SharedQuoteCompany | null;
  quoteLines: SharedSupplierQuoteLine[];
  quoteLinePrices: SharedSupplierQuoteLinePrice[];
} {
  return {
    quote: {
      supplierQuoteId: quote.supplierQuoteId,
      status: quote.status,
      expirationDate: quote.expirationDate,
      currencyCode: quote.currencyCode
    },
    company: company
      ? {
          name: company.name,
          logoLight: company.logoLight,
          logoDark: company.logoDark
        }
      : null,
    quoteLines: lines.map((line) => ({
      id: line.id,
      itemReadableId: line.itemReadableId,
      description: line.description,
      supplierQuoteLineType: line.supplierQuoteLineType,
      quantity: line.quantity,
      purchaseUnitOfMeasureCode: line.purchaseUnitOfMeasureCode,
      inventoryUnitOfMeasureCode: line.inventoryUnitOfMeasureCode,
      externalNotes: line.externalNotes
    })),
    quoteLinePrices: prices.map((price) => ({
      supplierQuoteLineId: price.supplierQuoteLineId,
      quantity: price.quantity,
      supplierUnitPrice: price.supplierUnitPrice,
      leadTime: price.leadTime,
      supplierShippingCost: price.supplierShippingCost,
      supplierTaxAmount: price.supplierTaxAmount
    }))
  };
}

/** One outside processing line to price, in the company currency. */
export type OutsideProcessingPriceLine = {
  quantity: number;
  unitCost: number;
  minimumCost: number;
};

/** A process group's price, in the supplier's currency. */
export type OutsideProcessingPrice = {
  /** The sum of quantity times unit cost. */
  baseTotal: number;
  /** The largest minimum of the group. */
  minimum: number;
  /** What the supplier charges for the group: the larger of the two. */
  total: number;
  lines: { supplierUnitPrice: number }[];
};

const nonNegative = (value: number) =>
  Number.isFinite(value) && value > 0 ? value : 0;

/**
 * Prices the outside processing lines of one process on one order. The
 * supplier charges its minimum once for the group, so the group pays the
 * larger of its base total and its largest minimum. A shortfall is spread in
 * proportion to each line's base amount, then by quantity, then in equal
 * parts. Release prices each line as a group of one; Reprice prices the group.
 *
 * @param exchangeRate - The order's rate, supplier units for one company
 * unit. A rate that is not positive reads as 1, as the generated columns do.
 */
export function priceOutsideProcessingLines(
  lines: OutsideProcessingPriceLine[],
  exchangeRate: number
): OutsideProcessingPrice {
  const rate =
    Number.isFinite(exchangeRate) && exchangeRate > 0 ? exchangeRate : 1;
  const inputs = lines.map((line) => ({
    quantity: nonNegative(line.quantity),
    unitCost: nonNegative(line.unitCost),
    minimumCost: nonNegative(line.minimumCost)
  }));
  const bases = inputs.map((line) => line.quantity * line.unitCost);
  const baseTotal = bases.reduce((sum, base) => sum + base, 0);
  const minimum = Math.max(0, ...inputs.map((line) => line.minimumCost));
  const total = Math.max(baseTotal, minimum);

  const quantityTotal = inputs.reduce((sum, line) => sum + line.quantity, 0);
  const unitPrice = (line: (typeof inputs)[number], index: number) => {
    if (minimum <= baseTotal) return line.unitCost;
    // Each line's share of the group total, then per unit of the line.
    const share =
      baseTotal > 0
        ? (total * bases[index]!) / baseTotal
        : quantityTotal > 0
          ? (total * line.quantity) / quantityTotal
          : total / inputs.length;
    return line.quantity > 0 ? share / line.quantity : share;
  };

  return {
    baseTotal: round(baseTotal * rate),
    minimum: round(minimum * rate),
    total: round(total * rate),
    lines: inputs.map((line, index) => ({
      supplierUnitPrice: round(unitPrice(line, index) * rate)
    }))
  };
}

// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { describe, expect, it } from "vitest";
import {
  buildTaxCodeMappingLookup,
  NO_TAX_CODE_MAPPING_ID,
  noTaxCodeFallbackDirections
} from "../../core/tax-mapping";
import type { Xero } from "./models";
import { toXeroTaxRateOptions } from "./provider";
import { resolveXeroTaxType, XERO_NO_TAX, type XeroTaxContext } from "./tax";

const RATES: Xero.TaxRate[] = [
  {
    TaxType: "OUTPUT2",
    Name: "20% (VAT on Income)",
    EffectiveRate: 20,
    ReportTaxType: "OUTPUT",
    CanApplyToRevenue: true,
    CanApplyToExpenses: false
  },
  {
    TaxType: "INPUT2",
    Name: "20% (VAT on Expenses)",
    EffectiveRate: 20,
    ReportTaxType: "INPUT",
    CanApplyToRevenue: false,
    CanApplyToExpenses: true,
    CanApplyToLiabilities: false
  },
  {
    TaxType: "ZERORATEDOUTPUT",
    Name: "Zero Rated Income",
    EffectiveRate: 0,
    CanApplyToRevenue: true,
    CanApplyToExpenses: false
  },
  { TaxType: "NONE", Name: "No VAT", EffectiveRate: 0 }
];

const context = (overrides: Partial<XeroTaxContext> = {}): XeroTaxContext => ({
  catalogLoaded: true,
  reverseChargeCodeIds: new Set(["ecrc"]),
  noTaxCodeFallback: new Set(["sales"]),
  mappings: buildTaxCodeMappingLookup([
    {
      taxCodeId: "uk20",
      direction: "purchase",
      externalId: "INPUT2",
      externalName: "20% (VAT on Expenses)",
      externalRate: 0.2
    },
    {
      taxCodeId: NO_TAX_CODE_MAPPING_ID,
      direction: "sales",
      externalId: "ZERORATEDOUTPUT",
      externalName: "Zero Rated Income",
      externalRate: 0
    }
  ]),
  options: toXeroTaxRateOptions(RATES),
  accountClassByCode: new Map([
    ["2125", "liability"],
    ["5000", "expense"]
  ]),
  ...overrides
});

const line = {
  documentId: "doc_1",
  direction: "purchase" as const,
  taxCodeId: "uk20" as string | null,
  taxPercent: 0.2,
  netAmount: 100,
  taxAmount: 20,
  decimalPlaces: 2
};

describe("resolveXeroTaxType", () => {
  it("refuses a rate Xero cannot apply to the line's account class", () => {
    expect(() =>
      resolveXeroTaxType({ ...line, context: context(), accountCode: "2125" })
    ).toThrow(
      expect.objectContaining({
        failure: expect.objectContaining({
          errorCode: "UNMAPPED_TAX_CODES",
          warning: true
        })
      })
    );
    expect(
      resolveXeroTaxType({ ...line, context: context(), accountCode: "5000" })
    ).toBe("INPUT2");
  });
});

// Which company's and provider's mappings the loader reads is tested in
// tests/integration/integrations/accounting-sync/xero-documents.ee.test.ts.
describe("the no-tax-code fallback", () => {
  const used = [
    {
      id: "uk20",
      name: "UK 20%",
      active: true,
      reverseCharge: false,
      usedForSales: true,
      usedForPurchase: false
    }
  ];
  const fallback = {
    taxCodeId: NO_TAX_CODE_MAPPING_ID,
    direction: "sales" as const
  };
  const untaxed = {
    ...line,
    taxCodeId: null,
    taxPercent: 0,
    taxAmount: 0,
    direction: "sales" as const
  };

  it("sends untaxed lines at the mapped fallback once the direction uses codes", () => {
    const noTaxCodeFallback = noTaxCodeFallbackDirections(used, [fallback]);
    expect(noTaxCodeFallback).toEqual(new Set(["sales"]));
    expect(
      resolveXeroTaxType({
        ...untaxed,
        context: context({ noTaxCodeFallback })
      })
    ).toBe("ZERORATEDOUTPUT");
  });

  it("sends untaxed lines at NONE, never parks, while the fallback is unmapped", () => {
    const noTaxCodeFallback = noTaxCodeFallbackDirections(used, []);
    expect(noTaxCodeFallback).toEqual(new Set());
    expect(
      resolveXeroTaxType({
        ...untaxed,
        context: context({ noTaxCodeFallback })
      })
    ).toBe(XERO_NO_TAX);
    expect(noTaxCodeFallbackDirections([], [fallback])).toEqual(new Set());
  });
});

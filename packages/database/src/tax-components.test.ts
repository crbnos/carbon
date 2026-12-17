// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { SCALE } from "./precision.ts";
import {
  effectiveComponents,
  groupByTaxRate,
  lineRateMismatches,
  lineTaxBase,
  lockedComponentEdits,
  memoAmounts,
  receiptLineTax,
  receiptUnitCost,
  splitLineTax,
  type TaxCodeInput,
  type TaxComponentInput,
  taxCodesWithoutComponents
} from "./tax-components.ts";

function component(
  overrides: Partial<TaxComponentInput> = {}
): TaxComponentInput {
  return {
    id: "c1",
    name: "VAT",
    taxAuthorityId: null,
    taxPercent: 0.2,
    recoverablePercent: 0,
    sequence: 1,
    isCompound: false,
    taxReceivedAccountId: null,
    taxPaidAccountId: null,
    effectiveDate: null,
    expirationDate: null,
    ...overrides
  };
}

describe("effectiveComponents", () => {
  it("orders components by sequence", () => {
    const ordered = effectiveComponents(
      {
        components: [
          component({ id: "city", sequence: 2 }),
          component({ id: "state", sequence: 1 })
        ]
      },
      "2026-10-16"
    );
    expect(ordered.map((c) => c.id)).toEqual(["state", "city"]);
  });
});

describe("splitLineTax", () => {
  it("returns nothing for a line with no components", () => {
    expect(
      splitLineTax({ base: 100, lineTax: 8, components: [], scale: SCALE })
    ).toEqual([]);
  });
});

describe("lineTaxBase", () => {
  const args = {
    merchandise: 100,
    addOnCost: 20,
    shippingCost: 10,
    allocatedHeaderShipping: 5
  };

  it("leaves header shipping out unless the code taxes shipping", () => {
    expect(lineTaxBase({ ...args, taxesShipping: false })).toBe(130);
    expect(lineTaxBase({ ...args, taxesShipping: true })).toBe(135);
  });
});

describe("receiptUnitCost", () => {
  const args = {
    unitPrice: 100,
    conversionFactor: 1,
    purchaseQuantity: 10,
    taxAmount: 200,
    shippingCost: 30
  };

  it("leaves fully recoverable tax out of the unit cost", () => {
    expect(receiptUnitCost({ ...args, recoverableTaxAmount: 200 })).toBe(103);
  });

  it("converts purchase units to inventory units", () => {
    expect(
      receiptUnitCost({
        ...args,
        conversionFactor: 2,
        recoverableTaxAmount: 0
      })
    ).toBe(61.5);
  });
});

describe("groupByTaxRate", () => {
  const row = (id: string, taxCodeId: string | null, taxPercent: number) => ({
    id,
    taxCodeId,
    taxPercent
  });

  it("groups lines with no code by their bare percent, apart from coded lines at the same rate", () => {
    const groups = groupByTaxRate(
      [
        row("a", null, 0.0825),
        row("b", null, 0.0825),
        row("c", null, 0),
        row("d", "tx", 0.0825)
      ],
      (r) => r
    );
    expect(
      groups.map((g) => [g.taxCodeId, g.taxPercent, g.rows.map((r) => r.id)])
    ).toEqual([
      [null, 0.0825, ["a", "b"]],
      [null, 0, ["c"]],
      ["tx", 0.0825, ["d"]]
    ]);
  });
});

describe("memoAmounts", () => {
  it("settles a zero-decimal currency in whole units", () => {
    expect(memoAmounts(1001, 0.1, 0)).toEqual({
      netAmount: 1001,
      taxAmount: 100,
      amount: 1101
    });
  });
});

describe("the tax point", () => {
  // State 7.25% + County 2.25%, the County rate rising to 2.5% on
  // 2027-01-01: an invoice issued 2026-12-30 at 9.5%, posted 2027-01-04.
  const code: TaxCodeInput = {
    id: "code",
    calculationType: "Normal",
    taxesShipping: false,
    components: [
      component({ id: "state", taxPercent: 0.0725, sequence: 1 }),
      component({
        id: "county-old",
        taxPercent: 0.0225,
        sequence: 2,
        expirationDate: "2026-12-31"
      }),
      component({
        id: "county-new",
        taxPercent: 0.025,
        sequence: 2,
        effectiveDate: "2027-01-01"
      })
    ]
  };

  it("names a code with no component in force on the date, and a missing code", () => {
    const expired = {
      components: [component({ id: "gone", expirationDate: "2026-12-31" })]
    };
    const codes = new Map([
      ["code", code],
      ["expired", expired]
    ]);
    expect(
      taxCodesWithoutComponents(
        codes,
        ["code", "expired", "expired", null, "missing"],
        "2027-01-04"
      )
    ).toEqual(["expired", "missing"]);
    expect(
      taxCodesWithoutComponents(codes, ["code", "expired"], "2026-12-30")
    ).toEqual([]);
  });

  it("finds a coded line whose stored rate is not the code's rate on the tax point", () => {
    const codes = new Map([["code", code]]);
    // An order line rated on 2026-12-30 (9.5%), invoiced on 2027-01-04 (9.75%).
    const orderLine = { id: "l1", taxCodeId: "code", taxPercent: "0.095" };
    const rerated = { id: "l2", taxCodeId: "code", taxPercent: 0.0975 };
    const uncoded = { id: "l3", taxCodeId: null, taxPercent: 0.05 };
    expect(
      lineRateMismatches([orderLine, rerated, uncoded], codes, "2027-01-04")
    ).toEqual([{ line: orderLine, chargedPercent: 0.0975 }]);
    expect(
      lineRateMismatches([orderLine, uncoded], codes, "2026-12-30")
    ).toEqual([]);
  });
});

describe("receiptLineTax", () => {
  const code = (calculationType: TaxCodeInput["calculationType"]) => ({
    id: "vat",
    calculationType,
    taxesShipping: false,
    components: [component({ recoverablePercent: 0.25 })]
  });

  it("carries the supplier's tax less its recoverable share", () => {
    expect(
      receiptLineTax({ base: 1000, taxAmount: 200, code: code("Normal") })
    ).toEqual({ taxAmount: 200, recoverableTaxAmount: 50 });
  });

  it("ignores a supplier tax amount on a Reverse Charge line and carries the non-recoverable self-assessed tax", () => {
    expect(
      receiptLineTax({
        base: 1000,
        taxAmount: 200,
        code: code("Reverse Charge")
      })
    ).toEqual({ taxAmount: 0, recoverableTaxAmount: -150 });
  });

  it("keeps the historical cost with no code", () => {
    expect(
      receiptLineTax({ base: 1000, taxAmount: 80, code: undefined })
    ).toEqual({ taxAmount: 80, recoverableTaxAmount: 0 });
  });
});

describe("lockedComponentEdits", () => {
  const stored = [
    component({ id: "posted", name: "VAT 20", taxPercent: 0.2 }),
    component({ id: "fresh", name: "VAT 5", taxPercent: 0.05 })
  ];
  const postedThrough = new Map([["posted", "2026-03-31"]]);
  const keep = (overrides: Partial<TaxComponentInput> = {}) => ({
    ...stored[0]!,
    ...overrides
  });
  const edits = (
    submitted: Parameters<typeof lockedComponentEdits>[0]["submitted"]
  ) => lockedComponentEdits({ stored, submitted, postedThrough });

  it("refuses a posted component's rate, recoverable percent, compounding or effective date", () => {
    expect(edits([keep({ taxPercent: 0.175 })])).toEqual(["VAT 20"]);
    expect(edits([keep({ recoverablePercent: 1 })])).toEqual(["VAT 20"]);
    expect(edits([keep({ isCompound: true })])).toEqual(["VAT 20"]);
    expect(edits([keep({ effectiveDate: "2026-01-01" })])).toEqual(["VAT 20"]);
  });

  it("lets a posted component expire on or after its last posting, never before", () => {
    expect(edits([keep({ expirationDate: "2026-03-31" })])).toEqual([]);
    expect(edits([keep({ expirationDate: "2026-06-30" })])).toEqual([]);
    expect(edits([keep({ expirationDate: "2026-03-30" })])).toEqual(["VAT 20"]);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  applyRate,
  assertBalanced,
  deriveRate,
  distributeRoundingResidual,
  round,
  SCALE,
  scrapAllowance,
  sumAtScale,
  sumDecimals
} from "./precision.ts";

describe("round", () => {
  it("passes non-finite values through", () => {
    expect(round(Infinity)).toBe(Infinity);
    expect(round(-Infinity)).toBe(-Infinity);
    expect(Number.isNaN(round(NaN))).toBe(true);
  });
});

it("sums ledger decimals before choosing a currency precision", () => {
  expect(sumDecimals([1e12, 0.794999, -1e12])).toBe(0.794999);
  expect(sumDecimals([0.1, 0.2, -0.3])).toBe(0);
  expect(sumDecimals([1e-7, -2e-7])).toBe(-1e-7);
  expect(sumDecimals([NaN])).toBeNaN();
});

describe("sumAtScale", () => {
  it("preserves a half-cent through cancellation and rounds away from zero", () => {
    expect(sumAtScale([1e12, -0.005, -1e12], 2)).toBe(-0.01);
    expect(sumAtScale([0.005, -1e-7], 2)).toBe(0);
  });

  it("refuses totals that cannot retain every minor unit", () => {
    expect(sumAtScale([Number.MAX_SAFE_INTEGER, 1], 0)).toBeNaN();
    expect(sumAtScale([90_000_000_000_000, 0.01], 2)).toBeNaN();
  });
});

describe("scrapAllowance", () => {
  it("ceils rather than rounds — 2.00001 units of scrap needs 3", () => {
    expect(scrapAllowance(200001, 0.00001)).toBe(3);
  });
});

describe("deriveRate", () => {
  it("is zero when there is no base to divide by", () => {
    expect(deriveRate(5, 0)).toBe(0);
    expect(deriveRate(5, -1)).toBe(0);
  });

  it("round-trips a typed rate through applyRate at internal scale", () => {
    expect(deriveRate(applyRate(9, 0.0625, 5), 9)).toBe(0.0625);
  });
});

describe("assertBalanced", () => {
  it("honors an explicit business tolerance", () => {
    expect(() => assertBalanced(100, 100.005, 0.01)).not.toThrow();
    expect(() => assertBalanced(100, 100.02, 0.01)).toThrow(/does not balance/);
  });
});

describe("distributeRoundingResidual", () => {
  const sum = (values: number[]) =>
    round(
      values.reduce((t, v) => t + v, 0),
      SCALE
    );

  it("takes a deficit from the most over-rounded parts", () => {
    // 0.128 rounds UP to 0.13, so those two parts owe a unit back; 0.121 rounds
    // DOWN and is asked last. One unit is owed, so only the first over-rounded
    // part gives it up.
    const allocated = distributeRoundingResidual(
      [0.128, 0.128, 0.121],
      0.37,
      2
    );
    expect(sum(allocated)).toEqual(0.37);
    expect(allocated).toEqual([0.12, 0.13, 0.12]);
  });

  it("keeps signed parts on their own side of zero", () => {
    const allocated = distributeRoundingResidual(
      [1.005, -0.335, -0.335],
      0.34,
      2
    );
    expect(sum(allocated)).toEqual(0.34);
    expect(allocated[0]! > 0).toEqual(true);
    expect(allocated.slice(1).every((v) => v < 0)).toEqual(true);
  });

  it("refuses a residual larger than one unit per part — that is a real disagreement", () => {
    expect(() => distributeRoundingResidual([1.0, 2.0], 10.0, 2)).toThrow(
      "exceeds"
    );
  });

  it("refuses non-finite inputs", () => {
    expect(() => distributeRoundingResidual([1, Number.NaN], 1, 2)).toThrow(
      "finite"
    );
  });

  it("never reverses a part's sign to place the residual", () => {
    // Reported on PR #1599: mixed-sign tax components. The deficit unit used to
    // land on the only positive part (it had the smallest rounding error),
    // turning a +0.001 tax into -0.01 against positive revenue — the exact shape
    // this helper exists to prevent.
    const exact = [-0.028, -0.028, 0.001];
    const allocated = distributeRoundingResidual(exact, -0.07, 2);
    expect(sum(allocated)).toEqual(-0.07);
    expect(allocated).toEqual([-0.04, -0.03, 0]);
    for (const [index, value] of allocated.entries()) {
      if (value !== 0 && exact[index] !== 0) {
        expect(Math.sign(value)).toEqual(Math.sign(exact[index]!));
      }
    }
  });

  it("refuses a target that can only be met by reversing a sign", () => {
    expect(() => distributeRoundingResidual([0.001, 0.001], -0.02, 2)).toThrow(
      "reversing"
    );
  });
});

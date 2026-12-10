// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { expect, it } from "vitest";
import {
  calculateSettlementFx,
  toBaseAmount,
  toDocumentAmount
} from "./accounting-currency.ts";

it("160.01 at rate16000 cannot be recovered from rounded carrying base", () => {
  const carryingBase = toBaseAmount(160.01, 16000);
  expect(carryingBase).toEqual(0.01);
  expect(toDocumentAmount(carryingBase, 16000, 2)).toEqual(160);
  expect(toBaseAmount(0.01, 16000)).toEqual(0);
});

for (const rate of [
  0,
  -1,
  Number.NaN,
  Number.POSITIVE_INFINITY,
  Number.NEGATIVE_INFINITY
]) {
  it(`currency conversion rejects invalid rate ${rate}`, () => {
    expect(() => toBaseAmount(100, rate)).toThrow("rate");
    expect(() => toDocumentAmount(100, rate, 2)).toThrow("rate");
    expect(() =>
      calculateSettlementFx({
        appliedAmount: 100,
        sourceAmount: 110,
        sourceExchangeRate: rate,
        isAR: true
      })
    ).toThrow("rate");
  });
}

it("realized FX rounds once at internal precision, preserving tiny source-only applications", () => {
  expect(
    calculateSettlementFx({
      appliedAmount: 100,
      sourceAmount: 110,
      sourceExchangeRate: 1.15,
      isAR: true
    })
  ).toEqual(-4.34783);
  expect(
    calculateSettlementFx({
      appliedAmount: 100,
      sourceAmount: 120,
      sourceExchangeRate: 1.15,
      isAR: true
    })
  ).toEqual(4.34783);
  expect(
    calculateSettlementFx({
      appliedAmount: 0,
      sourceAmount: 0.01,
      sourceExchangeRate: 16000,
      isAR: true
    })
  ).toEqual(0);
});

it("realized FX rejects negative and nonfinite principal inputs", () => {
  for (const invalid of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
    expect(() =>
      calculateSettlementFx({
        appliedAmount: invalid,
        sourceAmount: 1,
        sourceExchangeRate: 1,
        isAR: true
      })
    ).toThrow();
    expect(() =>
      calculateSettlementFx({
        appliedAmount: 1,
        sourceAmount: invalid,
        sourceExchangeRate: 1,
        isAR: true
      })
    ).toThrow();
    expect(() =>
      calculateSettlementFx({
        appliedAmount: 1,
        sourceAmount: 1,
        sourceExchangeRate: 1,
        sourceBaseAmount: invalid,
        isAR: true
      })
    ).toThrow();
  }
});

it("recorded source carrying residual governs FX on its final allocation", () => {
  const input = {
    appliedAmount: 0.33333,
    sourceAmount: 1,
    sourceExchangeRate: 3,
    sourceBaseAmount: 0.33334
  };
  expect(calculateSettlementFx({ ...input, isAR: true })).toEqual(0.00001);
  expect(calculateSettlementFx({ ...input, isAR: false })).toEqual(-0.00001);
});

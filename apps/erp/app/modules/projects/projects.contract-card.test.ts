// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import { sumInBase } from "./projects.utils";

describe("sumInBase", () => {
  it("converts each amount at its own document's rate before adding", () => {
    // 90 EUR at 0.9 EUR per USD is 100 USD; 300 USD at 1 stays 300.
    expect(
      sumInBase([
        { amount: 90, exchangeRate: 0.9 },
        { amount: 300, exchangeRate: 1 }
      ])
    ).toEqual({ total: 400, unusableRates: 0 });
  });

  it("counts an amount without a usable rate as it is, and reports it", () => {
    expect(
      sumInBase([
        { amount: 50, exchangeRate: null },
        { amount: 20, exchangeRate: 0 },
        { amount: 10, exchangeRate: Number.NaN }
      ])
    ).toEqual({ total: 80, unusableRates: 3 });
  });

  it("is zero for no amounts", () => {
    expect(sumInBase([])).toEqual({ total: 0, unusableRates: 0 });
  });
});

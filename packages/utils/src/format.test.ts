// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { describe, expect, it } from "vitest";
import {
  currencyDisplay,
  formatMoney,
  formatPercent,
  formatQuantity,
  INPUT_STEP,
  moneyFormatOptions,
  moneyParts,
  plainAmount,
  rateFormatOptions
} from "./format";

describe("formatPercent", () => {
  it("renders up to 3 digits, only when real", () => {
    expect(formatPercent(0.0625, "en-US")).toBe("6.25%");
    expect(formatPercent(0.06255, "en-US")).toBe("6.255%");
    expect(formatPercent(0.05, "en-US")).toBe("5%");
  });
});

describe("formatMoney", () => {
  it("pads to the currency's decimals, so the width states the amount in full", () => {
    expect(formatMoney(300, "en-US", "USD", 2)).toBe("$300.00");
    expect(formatMoney(3.5, "en-US", "USD", 2)).toBe("$3.50");
    expect(formatMoney(0, "en-US", "USD", 2)).toBe("$0.00");
    expect(formatMoney(-0.000001, "en-US", "USD", 2)).toBe("$0.00");
    expect(formatMoney(-0.005, "en-US", "USD", 2)).toBe("-$0.01");
    expect(formatMoney(1234.5, "en-US", "USD", 2)).toBe("$1,234.50");
  });
});

describe("formatQuantity", () => {
  it("uses locale separators", () => {
    expect(formatQuantity(1234.5, "de-DE")).toBe("1.234,5");
  });
});

describe("INPUT_STEP", () => {
  // react-aria commits a whole multiple of the step: step 0.0001 turned a
  // typed 6.255% into 6.25%, silently, before anything could format it.
  it.each(["percent", "quantity", "exchangeRate", "rate"] as const)(
    "%s commits every value its five decimals can hold",
    (field) => {
      for (const value of [0.0625, 0.06255, 0.12345, 0.05, 0.001, 0.00001]) {
        const steps = value / INPUT_STEP[field];
        expect(steps).toBeCloseTo(Math.round(steps), 9);
      }
    }
  );

  it("steps settlement money in its own smallest unit", () => {
    expect(INPUT_STEP.money(2)).toBe(0.01);
    expect(INPUT_STEP.money(0)).toBe(1);
    expect(INPUT_STEP.money(3)).toBe(0.001);
  });
});

describe("rateFormatOptions — the price kind (issue #1203)", () => {
  const fmt = (v: number, currency = "USD", decimals = 2) =>
    new Intl.NumberFormat(
      "en-US",
      rateFormatOptions(currency, decimals)
    ).format(v);

  it("still PADS to the currency's decimals — a price column stays aligned", () => {
    expect(fmt(300)).toBe("$300.00");
    expect(fmt(3.5)).toBe("$3.50");
    expect(fmt(0)).toBe("$0.00");
  });
});

describe("currencyDisplay — one rule for which symbol an amount carries", () => {
  it.each([
    // the base currency is the one the reader assumes: its narrow symbol
    ["en-GB", "USD", "USD", "narrowSymbol"],
    ["en-US", "CAD", "CAD", "narrowSymbol"],
    // a foreign currency that would read as the base currency: its code
    ["en-US", "USD", "CAD", "code"],
    // a foreign currency with its own symbol keeps the locale's normal one
    ["en-US", "CAD", "USD", "symbol"],
    ["de-DE", "USD", "EUR", "symbol"],
    // no base (a public page): Intl's default
    ["en-GB", "USD", null, "symbol"]
  ] as const)("%s %s with base %s → %s", (locale, currency, base, expected) => {
    expect(currencyDisplay(locale, currency, base)).toBe(expected);
  });

  it("names the amounts the way the reader expects", () => {
    const fmt = (locale: string, currency: string, base: string) =>
      new Intl.NumberFormat(
        locale,
        moneyFormatOptions(2, {
          currency,
          currencyDisplay: currencyDisplay(locale, currency, base)
        })
      ).format(1234.5);
    expect(fmt("en-GB", "USD", "USD")).toBe("$1,234.50");
    expect(fmt("en-US", "CAD", "CAD")).toBe("$1,234.50");
    expect(fmt("en-US", "USD", "CAD")).toBe("USD 1,234.50");
    expect(fmt("en-US", "CAD", "USD")).toBe("CA$1,234.50");
  });
});

describe("moneyParts — which digits of an amount are dimmed", () => {
  const parts = (
    value: number,
    locale: string,
    currency: string,
    decimals: number,
    {
      base = currency,
      minDecimalPlaces,
      rate = false,
      compact = false,
      signed = false
    }: {
      base?: string;
      minDecimalPlaces?: number;
      rate?: boolean;
      compact?: boolean;
      signed?: boolean;
    } = {}
  ) => {
    const presentation = {
      currencyDisplay: currencyDisplay(locale, currency, base),
      signed
    };
    const options = rate
      ? rateFormatOptions(currency, decimals, minDecimalPlaces, presentation)
      : moneyFormatOptions(decimals, {
          ...presentation,
          currency,
          minDecimalPlaces
        });
    const formatter = new Intl.NumberFormat(locale, {
      ...options,
      ...(compact ? { notation: "compact" as const } : {})
    });
    return moneyParts(formatter, value, { rate, compact });
  };

  it("signs a gain, never a zero", () => {
    expect(parts(5, "en-US", "USD", 2, { signed: true }).before).toBe("+$5");
    expect(parts(0, "en-US", "USD", 2, { signed: true }).before).toBe("$0");
  });

  it("never signs a zero, not even one that rounded to zero", () => {
    expect(parts(-0, "en-US", "USD", 2).before).toBe("$0");
    expect(parts(-0.001, "en-US", "USD", 2).before).toBe("$0");
    expect(parts(-0.4, "en-US", "USD", 0).before).toBe("$0");
    expect(parts(-0.6, "en-US", "USD", 0).before).toBe("\u2212$1");
  });

  it("keeps zero as $0.00", () => {
    expect(parts(0, "en-US", "USD", 2)).toEqual({
      before: "$0",
      fraction: ".00",
      after: "",
      dim: true
    });
  });

  it("does not dim a compact figure, whose fraction is significant", () => {
    expect(parts(1234567, "en-US", "USD", 2, { compact: true })).toEqual({
      before: "$1",
      fraction: ".23",
      after: "M",
      dim: false
    });
  });

  it("puts a foreign currency's code where the locale puts a symbol", () => {
    expect(parts(1234.5, "en-US", "USD", 2, { base: "CAD" })).toEqual({
      before: "USD 1,234",
      fraction: ".50",
      after: "",
      dim: true
    });
  });
});

describe("plainAmount — the number a spreadsheet reads", () => {
  it.each([
    [1234.56, 2, "1234.56"],
    [1234567.891, 2, "1234567.89"],
    [-500, 2, "-500.00"],
    [63, 0, "63"],
    [0.5, 3, "0.500"],
    [-0, 2, "0.00"]
  ])("%s at %s decimals → %s", (value, decimals, expected) => {
    expect(plainAmount(value, decimals)).toBe(expected);
  });
});

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { SCALE } from "@carbon/database/precision";

/** How a currency is named beside its amount — see `currencyDisplay`. */
export type CurrencyDisplay = "narrowSymbol" | "symbol" | "code";

/** How an amount is presented, never how many digits it has. */
export type MoneyPresentation = {
  /** Picked by `currencyDisplay`; Intl's own default ("symbol") when absent. */
  currencyDisplay?: CurrencyDisplay;
  /** On screen a zero never carries a sign, not even one that rounded to zero
   *  ("$0", never "−$0"); `true` also marks a gain ("+$5.00"). Left out, Intl's
   *  own default applies — what documents and editable fields keep. */
  signed?: boolean;
};

export type MoneyFormatOptions = MoneyPresentation & {
  /** The ISO code. Present -> the symbol renders ("$300.00"); absent -> a bare
   *  amount ("300.00") for surfaces that print the code separately, like the PDF
   *  amount columns. It is an INPUT to the money kind, not a second kind. */
  currency?: string;
  /** Drops the non-significant zeros when 0. See below. */
  minDecimalPlaces?: number;
  /** Raises the CEILING above the currency's decimals — see rateFormatOptions.
   *  Settlement amounts never pass this; only RATES do. */
  maxDecimalPlaces?: number;
};

/** The one stand-in when no currency is in play at all. ISO's own default. */
export const DEFAULT_CURRENCY_DECIMALS = 2;

/** What CLDR says a currency's settlement decimals are — JPY 0, USD 2, BHD 3.
 *  Per-currency, not per-locale, so the probe locale is arbitrary and the answer
 *  is cached for the process.
 *
 *  This is the ONLY fallback when a currency has no configured `decimalPlaces`
 *  row. Asking CLDR beats assuming 2, which is what made an unconfigured JPY
 *  field offer two decimal places. A malformed code throws, so 2 stands in — the
 *  same ISO default Intl uses for an unknown-but-well-formed one. */
const cldrDecimalsByCode = new Map<string, number>();
export function cldrCurrencyDecimals(currencyCode: string): number {
  const cached = cldrDecimalsByCode.get(currencyCode);
  if (cached !== undefined) return cached;

  let decimals = DEFAULT_CURRENCY_DECIMALS;
  try {
    decimals =
      new Intl.NumberFormat("en", {
        style: "currency",
        currency: currencyCode
      }).resolvedOptions().maximumFractionDigits ?? DEFAULT_CURRENCY_DECIMALS;
  } catch {
    // Not a valid ISO code — keep the default rather than throwing at render.
  }
  cldrDecimalsByCode.set(currencyCode, decimals);
  return decimals;
}

/** THE money kind. Money, per-unit prices, and bare document amounts are all
 *  this one thing: from the business's point of view a price is an amount in the
 *  same currency, so they render at the same decimals.
 *
 *  `decimalPlaces` is `currency.decimalPlaces` — the DB column, authoritative
 *  over Intl/CLDR, and never a literal. It is always the MAXIMUM.
 *
 *  `minDecimalPlaces` decides whether the non-significant zeros it implies are
 *  kept, and DEFAULTS to keeping them: "$300.00", "$3.50", "$0.00", "¥63".
 *  Fixed-width money is the accounting convention — it keeps columns of amounts
 *  aligned and an explicit ".00" reads as money rather than a bare count. Pass 0
 *  to drop the padding ("$300", "$3.5"); that is a per-company display
 *  preference (`companySettings.showCurrencyTrailingZeros`), which is why it is
 *  a parameter here rather than a second kind.
 *
 *  Display rounds to this width; STORAGE is a separate question — a value wider
 *  than the currency (a scale-5 unit price) is shown rounded, and the editable
 *  field commits at this width too (see INPUT_FORMAT). */
export function moneyFormatOptions(
  decimalPlaces: number,
  {
    currency,
    minDecimalPlaces = decimalPlaces,
    maxDecimalPlaces = decimalPlaces,
    currencyDisplay,
    signed
  }: MoneyFormatOptions = {}
): Intl.NumberFormatOptions {
  return {
    // The symbol is the only thing `currency` decides. Digits are the same
    // question either way, answered once here — answering it twice is how the
    // PDF column and the email of the same document came to disagree, one
    // following `currency.decimalPlaces` and the other capped at CLDR's 2.
    ...(currency
      ? {
          style: "currency" as const,
          currency,
          ...(currencyDisplay ? { currencyDisplay } : {})
        }
      : { style: "decimal" as const }),
    ...(signed === undefined
      ? {}
      : {
          signDisplay: signed ? ("exceptZero" as const) : ("negative" as const)
        }),
    minimumFractionDigits: minDecimalPlaces,
    maximumFractionDigits: maxDecimalPlaces
  };
}

// Keyed by the reader's locale, which arrives with the request: the bound keeps
// a stream of odd locale strings from growing it for the life of the process.
const MAX_CACHED_SYMBOLS = 500;
const symbolCache = new Map<string, string>();
function currencySymbol(
  locale: string,
  currency: string,
  display: "symbol" | "narrowSymbol"
): string {
  const key = `${locale}:${currency}:${display}`;
  const cached = symbolCache.get(key);
  if (cached !== undefined) return cached;

  let symbol = currency;
  try {
    symbol =
      new Intl.NumberFormat(locale, {
        style: "currency",
        currency,
        currencyDisplay: display
      })
        .formatToParts(0)
        .find((part) => part.type === "currency")?.value ?? currency;
  } catch {
    // Not a valid ISO code — the code itself is the only honest name.
  }
  if (symbolCache.size >= MAX_CACHED_SYMBOLS) symbolCache.clear();
  symbolCache.set(key, symbol);
  return symbol;
}

/** How to name `currency` for a reader whose company keeps its books in
 *  `baseCurrency`. Intl's default "symbol" is unambiguous across the world, so
 *  a USD company reading in en-GB sees "US$" on every amount; the base currency
 *  is the one the reader assumes, so it gets its narrow symbol ("$"). Another
 *  currency keeps the locale's normal symbol, unless that would read as the
 *  base currency — USD for a CAD company in en-US is "$", so it shows "USD".
 *
 *  No `baseCurrency` (a public page, read by a customer or supplier who does
 *  not share the company's books) keeps Intl's default. */
export function currencyDisplay(
  locale: string,
  currency: string,
  baseCurrency?: string | null
): CurrencyDisplay {
  if (!baseCurrency) return "symbol";
  if (currency === baseCurrency) return "narrowSymbol";
  return currencySymbol(locale, currency, "symbol") ===
    currencySymbol(locale, baseCurrency, "narrowSymbol")
    ? "code"
    : "symbol";
}

/** A formatted amount split for display: `fraction` is the decimal separator
 *  and the digits after it ("" when there are none), and `before`/`after` are
 *  everything either side of it, so a trailing symbol ("1.234,50 €") keeps its
 *  place. `dim` says whether the fraction is the settlement padding a reader
 *  can skip. The minus is the true minus sign, U+2212; strings that leave the
 *  screen (CSV, the clipboard) keep Intl's ASCII hyphen. */
export type MoneyParts = {
  before: string;
  fraction: string;
  after: string;
  dim: boolean;
};

export function moneyParts(
  formatter: Intl.NumberFormat,
  value: number,
  { rate = false, compact = false }: { rate?: boolean; compact?: boolean } = {}
): MoneyParts {
  const parts: MoneyParts = { before: "", fraction: "", after: "", dim: false };
  let seenFraction = false;
  for (const part of formatter.formatToParts(value)) {
    const text = part.type === "minusSign" ? "−" : part.value;
    if (part.type === "decimal" || part.type === "fraction") {
      parts.fraction += text;
      seenFraction = true;
    } else if (seenFraction) {
      parts.after += text;
    } else {
      parts.before += text;
    }
  }
  // A rate's digits past the currency's are the price itself, and in "$0.45"
  // the fraction is the whole amount; neither is padding to skip.
  const belowOne = value !== 0 && Math.abs(value) < 1;
  parts.dim = parts.fraction !== "" && !rate && !compact && !belowOne;
  return parts;
}

/** The amount as a spreadsheet reads it: "1234.56", "-500.00" — ASCII minus,
 *  no symbol, no grouping, the currency's decimals in full. */
export function plainAmount(value: number, decimalPlaces: number): string {
  return new Intl.NumberFormat("en-US", {
    ...moneyFormatOptions(decimalPlaces),
    useGrouping: false,
    signDisplay: "negative"
  }).format(value);
}

/** A RATE — a per-unit price, cost, or any value you MULTIPLY BY rather
 *  than settle. Same kind as money and it PADS the same way — a price
 *  column still reads "$300.00", "$3.50" — but the currency's decimals are only
 *  its FLOOR, not its ceiling. Above that it carries the storage scale.
 *
 *  Money and price differ by ROLE, which is why this is a second function and
 *  not a second set of digits:
 *
 *    settlement (total, line amount, payment, tax) -> what someone PAYS,
 *      and a currency cannot settle a fraction of its smallest unit;
 *    price/rate -> what you MULTIPLY BY, and $0.00123 per fastener is a real
 *      quoted price that a 2-decimal field silently turns into $0.00.
 *
 *  Every ERP splits these. Xero settles at 2 but takes 4 on UnitAmount (opt-in
 *  `unitdp=4`); QuickBooks Desktop settles at 2 and shows 5 in the Rate column;
 *  SAP keeps money at the currency's decimals and reaches sub-cent prices with a
 *  price unit (per 100/1000) instead. None of them widens settlement values.
 *
 *  On an editable field this is not decoration: react-aria commits
 *  `parse(format(x))`, so the ceiling here is what a typed price is STORED at.
 *  A 2-decimal ceiling is what issue #1203 reports — the columns already hold
 *  five decimals and the input was rounding them away before the save. */
export function rateFormatOptions(
  currency: string,
  decimalPlaces: number,
  minDecimalPlaces?: number,
  presentation: MoneyPresentation = {}
): Intl.NumberFormatOptions {
  return moneyFormatOptions(decimalPlaces, {
    ...presentation,
    currency,
    minDecimalPlaces,
    maxDecimalPlaces: Math.max(decimalPlaces, SCALE)
  });
}

/** Already-built currency options with a different MINIMUM — the company's
 *  trailing-zero preference, applied by the editable-field wrapper, which sees
 *  a finished options object rather than the kind that produced it.
 *
 *  Lives here because this file is the one place digit counts are chosen; a
 *  wrapper writing `minimumFractionDigits` itself is the drift
 *  `no-inline-fraction-digits` exists to catch. Only the minimum moves, so the
 *  value a field commits is unchanged (react-aria commits parse(format(x)) and
 *  padding zeros carry no value). */
export function withMinimumDecimals(
  options: Intl.NumberFormatOptions,
  minDecimalPlaces: number
): Intl.NumberFormatOptions {
  return { ...options, minimumFractionDigits: minDecimalPlaces };
}

/** How many digits a percent carries. A scale-5 fraction is 3 percent-digits,
 *  so a rate round-trips exactly through either of the two kinds below. */
const PERCENT_DIGITS = 3;

/** The digit-count kinds that take no arguments are frozen CONSTANTS, not
 *  factories. They are read on every render of every field and cell, and
 *  react-stately memoizes its NumberFormatter on the options object's identity —
 *  a fresh object per call defeats that memo and rebuilds the formatter each
 *  render. */

/** Rates (0-1 fractions): rendered as a percentage, "6.25%". */
export const PERCENT_FORMAT: Intl.NumberFormatOptions = Object.freeze({
  style: "percent",
  minimumFractionDigits: 0,
  maximumFractionDigits: PERCENT_DIGITS
});

/** Progress (0-1 fractions) beside a bar or as a headline figure: whole
 *  percents, "13%". A progress figure is read at a glance, and its decimals are
 *  noise — 12.834% of a budget says nothing 13% does not. Display only: never an
 *  input, where the digits are part of the stored value. */
export const PROGRESS_FORMAT: Intl.NumberFormatOptions = Object.freeze({
  style: "percent",
  minimumFractionDigits: 0,
  maximumFractionDigits: 0
});

/** The same rate typed as percentage POINTS — a bare 6.25 in a field already
 *  labelled "%", where the caller divides by 100. Same digits as the percent
 *  kind, so the two agree on what a rate can express. */
export const PERCENT_POINTS_FORMAT: Intl.NumberFormatOptions = Object.freeze({
  style: "decimal",
  minimumFractionDigits: 0,
  maximumFractionDigits: PERCENT_DIGITS
});

/** Quantities: full storage precision (trailing zeros never render — 3 stays
 *  "3"). FX rates are the same shape — a plain scale-5 multiplier, neither a
 *  0-1 percent nor a currency — and deliberately share this one constant rather
 *  than duplicating it. Intl's decimal default caps at 3 fraction digits, which
 *  silently truncates a stored value on an input's blur commit, so both have to
 *  be explicit. */
export const SCALE_FORMAT: Intl.NumberFormatOptions = Object.freeze({
  minimumFractionDigits: 0,
  maximumFractionDigits: SCALE
});

/** An inspection reading, judged against a tolerance band: never rounded
 *  (20 is Intl's ceiling), and ungrouped so it reads like the gauge. */
export const MEASUREMENT_FORMAT: Intl.NumberFormatOptions = Object.freeze({
  minimumFractionDigits: 0,
  maximumFractionDigits: 20,
  useGrouping: false
});

/** Editable inputs MUST use these: react-aria's blur commit runs parse(format(x)),
 *  making the input formatter part of the storage round-trip. */
export const INPUT_FORMAT = {
  percent: PERCENT_FORMAT,
  percentPoints: PERCENT_POINTS_FORMAT,
  quantity: SCALE_FORMAT,
  exchangeRate: SCALE_FORMAT,
  measurement: MEASUREMENT_FORMAT,
  /** Editable currency — money and per-unit prices alike, and the SAME digits
   *  they display with, padding included: an empty cost reads "$0.00".
   *  react-aria's blur commit is literally `setNumberValue(parse(format(x)))`,
   *  so this options object is what decides the precision a typed amount is
   *  STORED at: at USD's 2 places a typed 300.22121 commits as 300.22, and at
   *  JPY's 0 a typed 63.4 commits as 63. */
  money: (currency: string, decimalPlaces: number, minDecimalPlaces?: number) =>
    moneyFormatOptions(decimalPlaces, { currency, minDecimalPlaces }),
  /** A RATE input — a per-unit price or cost. The ceiling is the storage scale,
   *  not the currency's: react-aria commits parse(format(x)), so this is what
   *  lets a typed 0.00123 reach the column instead of committing as 0.00
   *  (#1203). MONEY is the settlement counterpart and caps at the currency. */
  rate: rateFormatOptions
};

const SCALE_STEP = 1 / 10 ** SCALE;

/** Stepper granularity, paired with the kinds above. react-aria SNAPS the
 *  committed value to the nearest multiple of `step`, so a step coarser than
 *  the field's scale truncates it — take the step from here or omit the prop. */
export const INPUT_STEP = {
  percent: SCALE_STEP,
  quantity: SCALE_STEP,
  exchangeRate: SCALE_STEP,
  /** Money steps in its own smallest unit (1 for JPY, 0.01 for USD) — a
   *  settlement amount cannot move by less than the currency settles in. */
  money: (decimalPlaces: number) => 1 / 10 ** decimalPlaces,
  /** A rate steps at the storage scale, because its FORMAT reaches that far
   *  (rateFormatOptions). react-aria snaps the committed value to a multiple of
   *  `step`, so `money`'s cent step on a rate field would truncate exactly the
   *  digits the format was widened to keep. */
  rate: SCALE_STEP
};

export function formatMoney(
  value: number,
  locale: string,
  currency: string,
  decimalPlaces: number,
  minDecimalPlaces?: number
): string {
  return new Intl.NumberFormat(
    locale,
    moneyFormatOptions(decimalPlaces, {
      currency,
      minDecimalPlaces,
      signed: false
    })
  ).format(value);
}

export function formatPercent(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, PERCENT_FORMAT).format(value);
}

export function formatQuantity(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, SCALE_FORMAT).format(value);
}

export function formatExchangeRate(value: number, locale: string): string {
  return new Intl.NumberFormat(locale, SCALE_FORMAT).format(value);
}

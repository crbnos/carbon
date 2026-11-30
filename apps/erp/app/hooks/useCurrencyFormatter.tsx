// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useRouteData } from "@carbon/react";
import {
  currencyDisplay,
  moneyFormatOptions,
  rateFormatOptions
} from "@carbon/utils/format";
import { useLocale } from "@react-aria/i18n";
import { path } from "~/utils/path";
import { useCurrencyDecimals, useCurrencyMinDecimals } from "./useCurrencies";

/** Everything a call site is allowed to override, and nothing else.
 *
 * The set is deliberately closed rather than the full `Intl.NumberFormatOptions`:
 * it is what the call sites actually pass, every value is a primitive, and
 * that is what lets the formatter cache below key on the fields instead of the
 * object. Widening it back to `Intl.NumberFormatOptions` reintroduces the
 * identity problem — add a field here instead. */
export type CurrencyFormatterOptions = {
  currency?: string;
  /** Overrides the configured lookup when the caller already has the row */
  decimalPlaces?: number;
  /** "$1.2M" for dashboard tiles, instead of the full amount. */
  compact?: boolean;
  /** Drop the fraction entirely — a report that deliberately shows whole units.
   *  Combined with `compact` this is "$1M" rather than "$1.2M". */
  wholeUnits?: boolean;
  /** A RATE rather than a settlement amount — a per-unit price or cost. Still
   *  padded to the currency's decimals, but allowed to exceed them up to the
   *  storage scale, so a $0.00123 fastener price displays as it is stored
   *  rather than as "$0.00". Matches what INPUT_FORMAT.rate commits. */
  rate?: boolean;
  /** "+$5.00" for a gain; a zero stays unsigned. */
  signed?: boolean;
};

// NOT useUser(): that THROWS when the authenticated route isn't mounted, and
// these are read on the public share pages, where no company is in scope.
function useCompanyBaseCurrency(): string | undefined {
  const authenticatedData = useRouteData<{
    company?: { baseCurrencyCode?: string | null };
  }>(path.to.authenticatedRoot);
  return authenticatedData?.company?.baseCurrencyCode ?? undefined;
}

/** The currency a base amount is shown in: <Money currency={baseCurrency}>. */
export function useBaseCurrency(): string {
  return useCompanyBaseCurrency() ?? "USD";
}

// A table renders one <Money> per cell, and each would otherwise build its own
// Intl.NumberFormat. Formatters are immutable, so every cell with the same
// options shares one. The key starts with the reader's locale, which arrives
// with the request, so the cache is bounded.
const MAX_CACHED_FORMATTERS = 500;
const formatters = new Map<string, Intl.NumberFormat>();

/**
 * Currency display — money and per-unit prices alike, because they are the same
 * kind. Digits come from `useCurrencyDecimals` — the group's configured
 * `currency.decimalPlaces` row, or CLDR's own digits for that currency when it
 * isn't configured.
 *
 * By default the amount is PADDED to those decimals, so its width states the
 * amount in full: "$300.00", "$3.50", "¥63", "BHD 0.563". A company can drop the
 * non-significant zeros by turning `showCurrencyTrailingZeros` off; that
 * preference is read here once (useCurrencyMinDecimals) rather than at every
 * call site.
 *
 * The symbol follows `currencyDisplay`: the base currency's narrow symbol, a
 * foreign currency's normal one, its code when that would read as the base.
 *
 * Callers pick a KIND, never a digit count: `rate` for a per-unit price (the
 * currency's decimals become a floor, not a ceiling), `wholeUnits` for a report
 * that shows whole amounts, `compact` for a "$1.2M" dashboard tile. On screen,
 * render amounts with <Money>, which uses this hook; a formatted string is for
 * where JSX cannot go.
 */
export function useCurrencyFormatter(options?: CurrencyFormatterOptions) {
  const baseCurrency = useCompanyBaseCurrency();
  const { locale } = useLocale();
  // Only a fallback: an unauthenticated caller always passes `currency`.
  const currency = options?.currency ?? baseCurrency ?? "USD";
  const currencyDecimals = useCurrencyDecimals(currency);
  const minDecimals = useCurrencyMinDecimals();
  const { decimalPlaces, compact, wholeUnits, rate, signed } = options ?? {};

  // `wholeUnits` is a digit count of zero, expressed as the intent rather than
  // the number — this hook names kinds, it does not choose digits.
  const decimals = wholeUnits ? 0 : (decimalPlaces ?? currencyDecimals);
  const min = wholeUnits ? 0 : minDecimals;
  const display = currencyDisplay(locale, currency, baseCurrency);
  const isRate = !!rate && !wholeUnits;

  const key = [
    locale,
    currency,
    decimals,
    min,
    display,
    isRate,
    !!compact,
    !!signed
  ].join("|");
  const cached = formatters.get(key);
  if (cached) return cached;

  const presentation = { currencyDisplay: display, signed: !!signed };
  const formatter = new Intl.NumberFormat(locale, {
    ...(isRate
      ? rateFormatOptions(currency, decimals, min, presentation)
      : moneyFormatOptions(decimals, {
          ...presentation,
          currency,
          minDecimalPlaces: min
        })),
    ...(compact
      ? { notation: "compact" as const, compactDisplay: "short" as const }
      : {})
  });
  if (formatters.size >= MAX_CACHED_FORMATTERS) formatters.clear();
  formatters.set(key, formatter);
  return formatter;
}

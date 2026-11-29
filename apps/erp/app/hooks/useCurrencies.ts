// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { RefreshRate, useLoaderQuery } from "@carbon/query";
import {
  cldrCurrencyDecimals,
  DEFAULT_CURRENCY_DECIMALS
} from "@carbon/utils/format";
import { createContext, useContext, useMemo } from "react";
import type { getCurrenciesList } from "~/modules/accounting/accounting.service";
import { path } from "~/utils/path";
import { useCompanySettings } from "./useCompanySettings";

type CurrencyList = NonNullable<
  Awaited<ReturnType<typeof getCurrenciesList>>["data"]
>;

/** Set by a route that loaded the list itself. The currencies API is
 *  `authorize`-gated, so the query below returns nothing on a public
 *  page and every amount silently falls back to CLDR — which is the one thing
 *  the standard says is NOT authoritative. */
const CurrenciesContext = createContext<CurrencyList | undefined>(undefined);

export const CurrenciesProvider = CurrenciesContext.Provider;

/**
 * The ISO currency list with the company group's configured `decimalPlaces`
 * riding along (null for a currency the group hasn't set up). Served through
 * the cached currencies clientLoader, so mounting this in many components
 * costs one network round-trip per session, not per mount.
 */
export function useCurrencies(): CurrencyList {
  const provided = useContext(CurrenciesContext);
  // A provided list means the route already has it and the endpoint is not
  // reachable anyway — asking would be a guaranteed 401 on every public view.
  const currencyFetcher = useLoaderQuery<
    Awaited<ReturnType<typeof getCurrenciesList>>
  >(provided ? null : path.to.api.currencies, {
    staleTime: RefreshRate.Never
  });

  return provided ?? currencyFetcher.data?.data ?? [];
}

/**
 * Resolve settlement decimals for ANY currency code — a stable function, for
 * the tables whose currency varies per row and so cannot call a hook per value.
 *
 * The group's configured `currency.decimalPlaces` row is authoritative; CLDR
 * decides only when the currency isn't configured or the list is still loading.
 * One index and one fallback policy, so a per-row table and a single-currency
 * field can never disagree about how wide an amount is.
 */
export function useCurrencyDecimalsLookup(): (
  currencyCode: string | null | undefined
) => number {
  const currencies = useCurrencies();

  return useMemo(() => {
    // Indexed rather than scanned: this runs inside every money formatter,
    // which in a table means once per row per render over the full ISO list.
    const configured = new Map(
      currencies.flatMap((c) =>
        c.decimalPlaces == null ? [] : [[c.code, c.decimalPlaces] as const]
      )
    );
    return (currencyCode) =>
      currencyCode
        ? (configured.get(currencyCode) ?? cldrCurrencyDecimals(currencyCode))
        : DEFAULT_CURRENCY_DECIMALS;
  }, [currencies]);
}

/** Settlement decimals for one currency — money inputs need a concrete number
 *  for `INPUT_FORMAT.money`, and display formatters want the same answer so an
 *  editable amount and the read-only one beside it agree. */
export function useCurrencyDecimals(
  currencyCode: string | null | undefined
): number {
  return useCurrencyDecimalsLookup()(currencyCode);
}

/**
 * The MINIMUM digits a currency amount displays with — the company's
 * `showCurrencyTrailingZeros` preference resolved to a number for
 * `moneyFormatOptions`.
 *
 * `undefined` means "pad to the currency's decimals" — the default, and what any
 * context without settings gets. A public page is NOT automatically one of those:
 * the quote share page hands its own service-role copy down through
 * `CompanySettingsProvider`, because the preference is how the company wants its
 * money to read, and a customer looking at the quote is exactly who it is for.
 */
export function useCurrencyMinDecimals(): number | undefined {
  const settings = useCompanySettings();
  return settings?.showCurrencyTrailingZeros === false ? 0 : undefined;
}

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ComboboxProps } from "@carbon/form";
import { useLoaderQuery } from "@carbon/query";
import { useLingui } from "@lingui/react/macro";
import { createContext, useContext, useMemo } from "react";
import { Combobox } from "~/components/Form";
import type { getCountries } from "~/modules/shared/shared.service";
import { path } from "~/utils/path";

type CountrySelectProps = Omit<ComboboxProps, "options">;

type CountryList = NonNullable<
  Awaited<ReturnType<typeof getCountries>>["data"]
>;

/** Set by a route that loaded the list itself: the countries API needs a
 *  company, which a user being onboarded does not have yet. */
const CountriesContext = createContext<CountryList | undefined>(undefined);

export const CountriesProvider = CountriesContext.Provider;

const Country = (props: CountrySelectProps) => {
  const { t } = useLingui();
  const options = useCountries();

  return <Combobox options={options} label={t`Country`} {...props} />;
};

Country.displayName = "Country";

export default Country;

export const useCountries = (enabled = true) => {
  const provided = useContext(CountriesContext);
  const countryFetcher = useLoaderQuery<
    Awaited<ReturnType<typeof getCountries>>
  >(enabled && !provided ? path.to.api.countries : null);
  const countries = provided ?? countryFetcher.data?.data;

  const options = useMemo(() => {
    return (countries ?? []).map((c) => ({
      value: c.alpha2,
      label: c.name
    }));
  }, [countries]);

  return options;
};

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { MoneyText } from "@carbon/react";
import {
  type CurrencyFormatterOptions,
  useCurrencyFormatter
} from "~/hooks/useCurrencyFormatter";

type MoneyProps = Omit<CurrencyFormatterOptions, "currency"> & {
  value: number | null | undefined;
  /** Required, so no amount takes the base currency by accident: a base
   *  amount passes the base currency (`useBaseCurrency`) explicitly. */
  currency: string;
  className?: string;
};

/** An amount on screen, in the currency it is in: dimmed decimals, tabular
 *  digits, the true minus sign (see MoneyText), "—" when there is no amount.
 *  Takes the same kinds as useCurrencyFormatter, whose formatted string is for
 *  where JSX cannot go: aria-labels, toasts, sentences, chart axes, exports. */
const Money = ({ value, className, ...options }: MoneyProps) => {
  const formatter = useCurrencyFormatter(options);
  if (value === null || value === undefined)
    return <span className={className}>—</span>;
  return (
    <MoneyText
      value={value}
      formatter={formatter}
      rate={options.rate}
      compact={options.compact}
      className={className}
    />
  );
};

export default Money;

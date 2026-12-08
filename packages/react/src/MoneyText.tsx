// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { moneyParts } from "@carbon/utils/format";
import { cn } from "./utils/cn";

type MoneyTextProps = {
  value: number;
  /** A currency formatter from the app's own hook; this component only lays
   *  out what it produces. */
  formatter: Intl.NumberFormat;
  /** A per-unit price: its digits past the currency's are never dimmed. */
  rate?: boolean;
  compact?: boolean;
  className?: string;
};

/** An amount on screen: whole units at full strength, the decimal separator and
 *  fraction dimmed relative to the current text colour (so a red or green
 *  amount stays red or green), tabular digits, never wrapped, and the true
 *  minus sign. The dimming is opacity on the fraction alone, so selecting and
 *  copying the amount still takes it whole. */
const MoneyText = ({
  value,
  formatter,
  rate,
  compact,
  className
}: MoneyTextProps) => {
  const { before, fraction, after, dim } = moneyParts(formatter, value, {
    rate,
    compact
  });
  return (
    <span className={cn("tabular-nums whitespace-nowrap", className)}>
      {before}
      {dim ? <span className="opacity-70">{fraction}</span> : fraction}
      {after}
    </span>
  );
};

export default MoneyText;

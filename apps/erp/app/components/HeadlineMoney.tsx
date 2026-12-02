// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Copy, Popover, PopoverContent, PopoverTrigger } from "@carbon/react";
import { plainAmount } from "@carbon/utils/format";
import { Trans, useLingui } from "@lingui/react/macro";
import { useCurrencyDecimals } from "~/hooks/useCurrencies";
import { useInLinkTile } from "./MetricCard";
import Money from "./Money";

type HeadlineMoneyProps = {
  value: number;
  currency: string;
};

/** A headline figure (a MetricCard value): whole units, so it fits and reads
 *  at a glance. Click or Enter opens the exact amount and a copy of the plain
 *  number for a spreadsheet. On a phone link tile the whole tile is the link,
 *  so there the figure is plain text. */
const HeadlineMoney = ({ value, currency }: HeadlineMoneyProps) => {
  const { t } = useLingui();
  const inLinkTile = useInLinkTile();
  const decimalPlaces = useCurrencyDecimals(currency);

  const figure = (
    <Money
      value={value}
      currency={currency}
      wholeUnits
      className="block text-2xl font-medium tracking-tight max-md:text-xl"
    />
  );
  if (inLinkTile) return figure;

  const plain = plainAmount(value, decimalPlaces);
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="block cursor-pointer rounded-sm text-left decoration-muted-foreground decoration-dotted underline-offset-4 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
        >
          {figure}
          {/* The figure is rounded; say so, and what the button does. */}
          <span className="sr-only">
            <Trans>, rounded. Show the exact amount</Trans>
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={t`Exact amount`}
        className="flex w-auto flex-col gap-1 p-3"
      >
        <Money
          value={value}
          currency={currency}
          className="text-lg font-medium tracking-tight"
        />
        <div className="flex items-center gap-2 text-sm text-muted-foreground">
          <span className="tabular-nums">{plain}</span>
          <Copy text={plain} label={t`Copy ${plain}`} />
        </div>
      </PopoverContent>
    </Popover>
  );
};

export default HeadlineMoney;

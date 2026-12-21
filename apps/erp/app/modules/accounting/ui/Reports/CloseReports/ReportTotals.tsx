// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import Money from "~/components/Money";
import { useBaseCurrency } from "~/hooks";

type ReportTotalsProps = {
  totals: { label: string; value: number }[];
};

/** The totals of every row that matches, loaded or not, in base currency. */
const ReportTotals = ({ totals }: ReportTotalsProps) => {
  const currency = useBaseCurrency();
  return (
    <dl className="flex w-full shrink-0 gap-x-8 gap-y-2 overflow-x-auto border-b border-border bg-card px-4 py-2 scrollbar-hide">
      {totals.map(({ label, value }) => (
        <div key={label} className="flex shrink-0 flex-col">
          <dt className="text-xs text-muted-foreground">{label}</dt>
          <dd className="text-sm font-medium">
            <Money value={value} currency={currency} />
          </dd>
        </div>
      ))}
    </dl>
  );
};

export default ReportTotals;

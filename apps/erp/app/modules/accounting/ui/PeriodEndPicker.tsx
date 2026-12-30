// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { DatePicker } from "@carbon/react";
import type { CalendarDate } from "@internationalized/date";
import { endOfMonth, parseDate } from "@internationalized/date";
import { useLingui } from "@lingui/react/macro";
import { useMemo, useState } from "react";

type PeriodEndPickerProps = {
  /** The month end the run covers up to, `YYYY-MM-DD`. */
  value: string;
  /** Gets the month end of the date picked. */
  onChange: (periodEnd: string) => void;
  minValue?: CalendarDate;
};

/** Picks the month end a run covers up to: any date means its month's end. */
export function PeriodEndPicker({
  value,
  onChange,
  minValue
}: PeriodEndPickerProps) {
  const { t } = useLingui();
  // A typed year arrives a digit at a time (2, 20, 202, 2027), so the field
  // keeps the date as typed and shows the month end once it is left. Moved to
  // the month end on each digit, February 2027 stuck at 0020-02-29: the 29th
  // is no date in the years 202 and 2027.
  const [typed, setTyped] = useState<CalendarDate | null>(null);
  // A new object on each render would reset what is half typed.
  const monthEnd = useMemo(() => parseDate(value), [value]);

  return (
    <div className="flex flex-col gap-2 pt-4">
      <span className="text-sm font-medium">{t`Period end`}</span>
      <DatePicker
        aria-label={t`Period end`}
        value={typed ?? monthEnd}
        minValue={minValue}
        onChange={(date) => {
          if (!date) return;
          setTyped(date);
          onChange(endOfMonth(date).toString());
        }}
        onBlur={() => setTyped(null)}
      />
    </div>
  );
}

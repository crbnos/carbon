// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { parseDate } from "@internationalized/date";
import { DateTime } from "~/components";

/** A start and end date on one line; in one year the year is said once:
 *  "1 Nov – 30 Nov 2026". */
export default function DateSpan({ from, to }: { from: string; to: string }) {
  const sameYear = parseDate(from).year === parseDate(to).year;
  return (
    <span className="whitespace-nowrap tabular-nums">
      <DateTime
        value={from}
        variant="date"
        dateOptions={sameYear ? { day: "numeric", month: "short" } : undefined}
      />{" "}
      – <DateTime value={to} variant="date" />
    </span>
  );
}

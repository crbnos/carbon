// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cn } from "@carbon/react";
import { Link } from "react-router";
import Money from "~/components/Money";

type AmountLinkProps = {
  value: number;
  currency: string;
  to: string;
  className?: string;
};

/** A total that opens the rows behind it. Not prefetched: each target reads a
 *  whole period. */
const AmountLink = ({ value, currency, to, className }: AmountLinkProps) => (
  <Link
    to={to}
    className={cn(
      "underline decoration-transparent underline-offset-4 hover:decoration-current focus-visible:decoration-current",
      className
    )}
  >
    <Money value={value} currency={currency} />
  </Link>
);

export default AmountLink;

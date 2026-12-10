// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { cn } from "@carbon/react";
import { useNow } from "#/hooks/useNow";
import { formatWait } from "./formatWait";

/** A live wait clock. Every clock on a screen shares one tick. */
export function WaitTime({
  since,
  className
}: {
  since: string;
  className?: string;
}) {
  const now = useNow();
  return (
    <time dateTime={since} className={cn("shrink-0 tabular-nums", className)}>
      {formatWait(since, now)}
    </time>
  );
}

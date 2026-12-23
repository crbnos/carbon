// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useInterval } from "@carbon/react";
import { useState } from "react";

/** Milliseconds since `since` (a `performance.now()` instant), ticking each second while it runs. */
export function useElapsed(since: number | null): number {
  const [now, setNow] = useState(() => performance.now());
  useInterval(() => setNow(performance.now()), since === null ? null : 1000);
  return since === null ? 0 : Math.max(0, now - since);
}

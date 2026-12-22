// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useEffect } from "react";

let loadedAt = Date.now();

/** When the shell's loader data last arrived in this browser. */
export function shellLoadedAt() {
  return loadedAt;
}

/**
 * Records when the shell's loader data arrives, for `shellLoadedAt`. Set from
 * the component, not in `shouldRevalidate`: link prefetching calls that too.
 */
export function useShellLoadedAt(loaderData: unknown) {
  useEffect(() => {
    loadedAt = Date.now();
  }, [loaderData]);
}

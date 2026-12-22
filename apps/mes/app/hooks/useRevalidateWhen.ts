// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useRevalidator } from "@carbon/query";
import { useEffect } from "react";

/** Revalidates the page once `stale` turns true, when no revalidation is already running. */
export function useRevalidateWhen(stale: boolean) {
  const revalidator = useRevalidator();
  useEffect(() => {
    if (stale && revalidator.state === "idle") {
      void revalidator.revalidate();
    }
  }, [stale, revalidator]);
}

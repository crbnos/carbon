// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { appStateAttributes } from "@carbon/testing";
import { useEffect } from "react";

/**
 * Sets `data-app-hydrated` on `<html>` once the page is hydrated, so an
 * end-to-end test never taps a button that has no handler yet. Whether the
 * app is idle, a test reads from React Router itself.
 */
export function AppState() {
  useEffect(() => {
    document.documentElement.setAttribute(appStateAttributes.hydrated, "");
  }, []);

  return null;
}

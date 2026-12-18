// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { appStateAttributes } from "@carbon/testing";
import { useEffect } from "react";
import { useLocation } from "react-router";
import { useIsomorphicLayoutEffect } from "./hooks/useIsomorphicLayoutEffect";

/**
 * Sets `data-app-hydrated` on `<html>` once the page is hydrated, so an
 * end-to-end test never taps a button that has no handler yet, and
 * `data-app-location` to the key of the location on screen. React Router
 * changes the URL and goes idle, then renders the page in a transition; a
 * layout effect runs as React commits it, so a test waits for the key to
 * match the router's before it reads or taps what is there.
 */
export function AppState() {
  const { key } = useLocation();

  useEffect(() => {
    document.documentElement.setAttribute(appStateAttributes.hydrated, "");
  }, []);

  // A layout effect on the client; on the server, where it would only warn,
  // it never runs anyway.
  useIsomorphicLayoutEffect(() => {
    document.documentElement.setAttribute(appStateAttributes.location, key);
  }, [key]);

  return null;
}

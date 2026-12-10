// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  startTransition,
  useEffect,
  useState,
  useSyncExternalStore
} from "react";

// The store never changes, so there is nothing to unsubscribe.
const unsubscribe = () => undefined;
const subscribe = () => unsubscribe;
let readServerSnapshot = false;
// Both return the same value, so React never re-renders to reconcile them:
// which one it called says whether this render hydrates.
const getSnapshot = () => {
  readServerSnapshot = false;
  return 0;
};
const getServerSnapshot = () => {
  readServerSnapshot = true;
  return 0;
};

/**
 * True while this render hydrates server HTML (and on the server), false on a
 * client render. Read it in a mount render, such as a state initializer.
 *
 * Unlike `useHydrated`, it never re-renders the component: a synchronous
 * update after hydration, above a Suspense boundary still hydrating, makes
 * React discard the boundary's server HTML.
 */
export function useIsHydrating(): boolean {
  useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
  return readServerSnapshot;
}

/**
 * `clientValue`, except on a mount that hydrates server HTML: that renders
 * `serverValue`, as the server did, and switches to `clientValue` in a
 * transition. A component that mounts on the client shows `clientValue` at once.
 * For a value the browser has and the server did not (a settled promise).
 */
export function useHydratedValue<T>(serverValue: T, clientValue: T): T {
  const hydrating = useIsHydrating();
  const [switched, setSwitched] = useState(!hydrating);

  useEffect(() => {
    if (!switched) startTransition(() => setSwitched(true));
  }, [switched]);

  return switched ? clientValue : serverValue;
}

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useHydratedValue } from "@carbon/react";
import { startTransition, useEffect, useState } from "react";

const settled = new WeakMap<Promise<unknown>, unknown>();

/**
 * Unwraps a promise a loader streamed instead of awaiting, keeping the last
 * value while a revalidation's replacement is pending. Pass the record id as
 * `scope` when the component stays mounted across records: a new scope drops
 * the last value, so one record never shows another's.
 */
export function useResolved<T>(
  promise: Promise<T> | null | undefined,
  fallback: T,
  scope?: string
): T {
  // Another reader of the same promise may have settled it already. A mount
  // that hydrates shows the fallback the server rendered first.
  const initial = useHydratedValue<T>(
    fallback,
    promise && settled.has(promise) ? (settled.get(promise) as T) : fallback
  );
  const [state, setState] = useState<{ scope?: string; value?: T }>({});

  useEffect(() => {
    if (!promise) return;
    let active = true;
    promise.then(
      (resolved) => {
        settled.set(promise, resolved);
        if (!active) return;
        // A transition: an urgent update here re-renders the shell while the
        // page's Suspense boundaries are still hydrating, and React discards
        // their server HTML to render them again on the client.
        startTransition(() => setState({ scope, value: resolved }));
      },
      () => undefined
    );
    return () => {
      active = false;
    };
  }, [promise, scope]);

  return "value" in state && state.scope === scope
    ? (state.value as T)
    : initial;
}

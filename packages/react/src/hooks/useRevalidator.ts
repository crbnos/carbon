// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCallback, useContext, useMemo } from "react";
import {
  type DataRouter,
  UNSAFE_DataRouterContext,
  // oxlint-disable-next-line no-restricted-imports -- this hook is the one that wraps it
  useRevalidator as useRouterRevalidator
} from "react-router";

/** A navigation runs, or a fetcher is posting. */
const isSaving = ({ navigation, fetchers }: DataRouter["state"]) =>
  navigation.state !== "idle" ||
  [...fetchers.values()].some((fetcher) => fetcher.state === "submitting");

// Routers that already hold a revalidation: more calls during one save run once.
const holding = new WeakSet<DataRouter>();

/**
 * Revalidates when the router stops saving. The router holds the call, not a
 * component: the one that asked (a modal, a row menu) is often gone by then.
 */
function revalidateAfterSave(router: DataRouter) {
  if (holding.has(router)) return;
  holding.add(router);
  const unsubscribe = router.subscribe((state) => {
    if (isSaving(state)) return;
    unsubscribe();
    holding.delete(router);
    // Not in the subscriber: React Router notifies before it finishes the
    // navigation, and the finish resets what a revalidation started here sets.
    // A microtask still runs before any render or test can see "idle".
    queueMicrotask(() => void router.revalidate());
  });
}

/**
 * `useRevalidator` whose `revalidate` never starts during a save. Import this
 * one, never React Router's (lint enforces it).
 *
 * A revalidation that starts during a save does harm:
 * - during the action, React Router drops the fetcher's redirect;
 * - during the navigation that follows the save, it restarts that navigation
 *   without the submission, so the page loads twice and anything that reads
 *   "this follows a save" from the navigation no longer sees it.
 *
 * A call made while a fetcher is submitting or a navigation is in flight is
 * held and runs once the router stops saving. The promise of a held call
 * resolves at once, before that reload: awaiting it does not wait for the data.
 */
export function useRevalidator() {
  const revalidator = useRouterRevalidator();
  const router = useContext(UNSAFE_DataRouterContext)?.router;

  const revalidate = useCallback(async () => {
    if (router && isSaving(router.state)) {
      revalidateAfterSave(router);
      return;
    }
    await revalidator.revalidate();
  }, [router, revalidator]);

  return useMemo(
    () => ({ revalidate, state: revalidator.state }),
    [revalidate, revalidator.state]
  );
}

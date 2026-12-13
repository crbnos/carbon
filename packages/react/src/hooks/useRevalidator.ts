// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCallback, useContext, useMemo } from "react";
import {
  type DataRouter,
  UNSAFE_DataRouterContext,
  useRevalidator as useRouterRevalidator
} from "react-router";

/** A navigation runs, a fetcher is posting, or a revalidation still loads. */
const isBusy = ({ navigation, fetchers, revalidation }: DataRouter["state"]) =>
  navigation.state !== "idle" ||
  revalidation !== "idle" ||
  [...fetchers.values()].some((fetcher) => fetcher.state === "submitting");

// Routers that already hold a revalidation: more calls while busy run once.
const holding = new WeakSet<DataRouter>();

/**
 * Revalidates when the router is idle. The router holds the call, not a
 * component: the one that asked (a modal, a row menu) is often gone by then.
 */
function revalidateWhenIdle(router: DataRouter) {
  if (holding.has(router)) return;
  holding.add(router);
  const unsubscribe = router.subscribe((state) => {
    if (isBusy(state)) return;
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
 * one, never React Router's (the `no-raw-revalidator` check enforces it).
 *
 * A revalidation that starts during a save does harm:
 * - during the action, React Router drops the fetcher's redirect;
 * - during the navigation that follows the save, it restarts that navigation
 *   without the submission, so the page loads twice and anything that reads
 *   "this follows a save" from the navigation no longer sees it.
 *
 * A call made while a fetcher is submitting, a navigation is in flight or a
 * revalidation is still loading is held and runs once the router is idle. A
 * new revalidation cancels the one in flight, so a poll faster than a slow
 * loader would otherwise cancel every load and never show new data. The
 * promise of a held call resolves at once, before that reload: awaiting it
 * does not wait for the data.
 */
export function useRevalidator() {
  const revalidator = useRouterRevalidator();
  const router = useContext(UNSAFE_DataRouterContext)?.router;

  const revalidate = useCallback(async () => {
    if (router && isBusy(router.state)) {
      revalidateWhenIdle(router);
      return;
    }
    await revalidator.revalidate();
  }, [router, revalidator]);

  return useMemo(
    () => ({ revalidate, state: revalidator.state }),
    [revalidate, revalidator.state]
  );
}

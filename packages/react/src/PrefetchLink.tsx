// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

"use client";

import { ForesightManager } from "js.foresight";
import { forwardRef, useCallback, useEffect, useRef, useState } from "react";
import type { LinkProps } from "react-router";
import { Link, PrefetchPageLinks, useHref, useLocation } from "react-router";

const ABSOLUTE_URL = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i;

/** A predicted link may prefetch again after this long: the time the browser
 *  keeps a prefetched response (`prefetchCacheMiddleware`). */
const PREDICT_AGAIN_AFTER_MS = 5_000;

/**
 * A `Link` that prefetches its destination when a click on it is coming: when
 * ForesightJS predicts it (the mouse heading for it, Tab moving towards it, a
 * first touch), and at the latest when the pointer goes down on it.
 *
 * `prefetch="intent"` prefetches on a 100 ms hover, so moving the mouse down a
 * list ran every hovered page's loaders for a click that mostly never came. A
 * press alone gives the page only the time between press and release as a head
 * start, about 100 ms, where a tab's loaders take about 160 to 260 ms in
 * production.
 *
 * The click reuses the prefetched response only because
 * `prefetchCacheMiddleware` (`@carbon/utils`) lets the browser keep it for a
 * few seconds. Without that header both requests reach the server, and the
 * browser holds the click's request until the prefetch's response arrives:
 * slower than no prefetch at all.
 *
 * Use this instead of `<Link prefetch="intent">`.
 */
export const PrefetchLink = forwardRef<
  HTMLAnchorElement,
  Omit<LinkProps, "prefetch">
>(({ onPointerDown, ...props }, forwardedRef) => {
  const href = useHref(props.to, { relative: props.relative });
  const location = useLocation();
  // Read when a prediction fires, which can be long after this render.
  const locationKey = useRef(location.key);
  useEffect(() => {
    locationKey.current = location.key;
  }, [location.key]);
  // The tags live only on the page that was showing when the link was pressed.
  // Left mounted, they prefetched the destination again after every later
  // navigation, for routes that page did not have yet. A new count remounts
  // them, so each press prefetches again.
  const [pressed, setPressed] = useState<{
    locationKey: string;
    count: number;
  } | null>(null);
  const canPrefetch =
    props.to !== "#" &&
    !(typeof props.to === "string" && ABSOLUTE_URL.test(props.to));
  const prefetch = useCallback(
    () =>
      setPressed((last) => ({
        locationKey: locationKey.current,
        count: (last?.count ?? 0) + 1
      })),
    []
  );

  const [element, setElement] = useState<HTMLAnchorElement | null>(null);
  const ref = useCallback(
    (node: HTMLAnchorElement | null) => {
      setElement(node);
      if (typeof forwardedRef === "function") forwardedRef(node);
      else if (forwardedRef) forwardedRef.current = node;
    },
    [forwardedRef]
  );
  useEffect(() => {
    if (!element || !canPrefetch) return;
    const manager = ForesightManager.instance;
    manager.register({
      element,
      callback: prefetch,
      name: href,
      reactivateAfter: PREDICT_AGAIN_AFTER_MS
    });
    return () => manager.unregister(element);
  }, [element, canPrefetch, href, prefetch]);

  return (
    <>
      <Link
        ref={ref}
        {...props}
        onPointerDown={(event) => {
          onPointerDown?.(event);
          // A modified or non-primary press opens a new tab or a menu: the
          // page being prefetched would not be the one that uses it.
          const plain =
            event.button === 0 &&
            !event.metaKey &&
            !event.ctrlKey &&
            !event.shiftKey &&
            !event.altKey;
          if (plain && canPrefetch) prefetch();
        }}
      />
      {pressed?.locationKey === location.key && (
        <PrefetchPageLinks key={pressed.count} page={href} />
      )}
    </>
  );
});
PrefetchLink.displayName = "PrefetchLink";

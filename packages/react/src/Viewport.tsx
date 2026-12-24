// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Viewport } from "@carbon/utils/viewport";
import {
  PHONE_QUERY,
  TABLET_QUERY,
  viewportHintCookie
} from "@carbon/utils/viewport";
import type { ReactNode } from "react";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore
} from "react";

type ViewportProviderProps = {
  /** Server hint (cookie or user agent), used until the media queries are read. */
  initialViewport: Viewport;
  children: ReactNode;
};

const Context = createContext<Viewport | null>(null);

const readViewport = (): Viewport => {
  if (window.matchMedia(PHONE_QUERY).matches) return "phone";
  if (window.matchMedia(TABLET_QUERY).matches) return "tablet";
  return "desktop";
};

/*
 * One store for every reader. Each reader with a media-query listener of its
 * own renders alone when its listener runs, before its neighbours' listeners:
 * a popover's trigger then renders its phone part inside a desktop root and
 * Radix throws. Here one listener records the size and tells every reader in
 * the same turn, so React renders them together.
 */
const readers = new Set<() => void>();
let recorded: Viewport | null = null;
let stopListening: (() => void) | null = null;

const subscribe = (onChange: () => void) => {
  if (readers.size === 0) {
    recorded = readViewport();
    const queries = [PHONE_QUERY, TABLET_QUERY].map((q) =>
      window.matchMedia(q)
    );
    const onQueryChange = () => {
      const next = readViewport();
      if (next === recorded) return;
      recorded = next;
      for (const reader of Array.from(readers)) reader();
    };
    for (const mql of queries) mql.addEventListener("change", onQueryChange);
    stopListening = () => {
      for (const mql of queries) {
        mql.removeEventListener("change", onQueryChange);
      }
    };
  }
  readers.add(onChange);
  return () => {
    readers.delete(onChange);
    if (readers.size > 0) return;
    stopListening?.();
    stopListening = null;
    recorded = null;
  };
};

// While anything listens, the recorded size: a media query matches before its
// change event fires, and a part that renders in between must not read ahead
// of its root.
const getViewport = (): Viewport => recorded ?? readViewport();

const noSubscription = () => () => undefined;

/**
 * Reads the viewport once for the whole tree, so every consumer sees the same
 * size in a render: a menu root and its trigger read separately could disagree
 * mid-resize and render a phone root around a desktop trigger. Seeds the first
 * render with the server's hint and records each change in the hint cookie.
 */
export const ViewportProvider = ({
  initialViewport,
  children
}: ViewportProviderProps) => {
  const viewport = useSyncExternalStore(
    subscribe,
    getViewport,
    () => initialViewport
  );

  useEffect(() => {
    const write = () => {
      document.cookie = viewportHintCookie(getViewport());
    };
    write();
    return subscribe(write);
  }, []);

  return <Context.Provider value={viewport}>{children}</Context.Provider>;
};

/**
 * The viewport size as three booleans, exactly one of them true. Use it only
 * where the component tree must change; style-only changes use `max-md:`
 * (phone) or `md:max-lg:` (tablet). Without a provider the server render is
 * desktop.
 */
export function useViewport(): {
  isPhone: boolean;
  isTablet: boolean;
  isDesktop: boolean;
} {
  const provided = useContext(Context);
  // Without a provider (tests, embeds, the academy), read the shared store.
  const own = useSyncExternalStore(
    provided ? noSubscription : subscribe,
    provided ? () => provided : getViewport,
    () => provided ?? "desktop"
  );
  const viewport = provided ?? own;
  return useMemo(
    () => ({
      isPhone: viewport === "phone",
      isTablet: viewport === "tablet",
      isDesktop: viewport === "desktop"
    }),
    [viewport]
  );
}

/*
 * Phones never move focus on their own: focusing a text field pops the
 * keyboard over the page. These two hooks are the one place that rule lives.
 */

export function usePhoneAutoFocus(autoFocus: boolean | undefined) {
  return useViewport().isPhone ? false : autoFocus;
}

/**
 * A Radix `onOpenAutoFocus` that, on phones, skips focusing the first field
 * and focuses the dialog's own container instead, then runs the caller's
 * handler. Focus still enters the dialog, so a screen reader is inside it and
 * reads its title, and no keyboard pops up.
 */
export function usePhoneOpenAutoFocus(handler?: (event: Event) => void) {
  const { isPhone } = useViewport();
  return (event: Event) => {
    if (isPhone) event.preventDefault();
    handler?.(event);
    if (!isPhone) return;
    // Radix dispatches the event on the focus-trapped content (tabIndex -1).
    const content = event.currentTarget;
    if (
      content instanceof HTMLElement &&
      !content.contains(document.activeElement)
    ) {
      content.focus({ preventScroll: true });
    }
  };
}

/**
 * Phones: a 44x44 tap target around a smaller control. A child element rather
 * than the control's ::after, which already draws the focus ring. Place it
 * first inside a `relative` control; it renders `display: none` elsewhere.
 */
export const HitArea = () => (
  <span
    aria-hidden
    className="hidden max-md:absolute max-md:m-0 max-md:block max-md:-inset-[max(0px,calc((44px-100%)/2))]"
  />
);

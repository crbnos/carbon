// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Not the package's index: servers load this file through `@carbon/auth`, and
// the index is every component.
import {
  CarbonContext,
  type ICarbonStore,
  setCarbonHmrStore
} from "@carbon/react/CarbonContext";
import { useInterval } from "@carbon/react/useInterval";
import { isBrowser } from "@carbon/utils/ssr";
import type React from "react";
import type { PropsWithChildren } from "react";
import { useEffect, useRef } from "react";
import { useFetcher } from "react-router";
import type { StoreApi } from "zustand";
import { createStore, useStore } from "zustand";
import type { AuthSession } from "../../types";
import { path } from "../../utils/path";
import { createCarbonWithAuthGetter } from "./client";

export { useCarbon } from "@carbon/react/CarbonContext";

/**
 * The browser's client and the token it acts with. An empty token clears the
 * last one, from realtime too.
 */
export function createCarbonStore(accessToken: string): StoreApi<ICarbonStore> {
  const store = {
    current: null
  } as React.MutableRefObject<StoreApi<ICarbonStore> | null>;
  store.current = createStore<ICarbonStore>((set, get) => ({
    accessToken,
    isRealtimeAuthSet: false,
    carbon: createCarbonWithAuthGetter(
      store as React.MutableRefObject<StoreApi<{ accessToken: string }>>
    ),
    setAuthToken: async (accessToken) => {
      const { carbon } = get();

      if (accessToken) {
        await carbon.realtime.setAuth(accessToken);
        set({ accessToken, isRealtimeAuthSet: true });
        return;
      }
      // No token (a console terminal nobody is pinned in at): realtime
      // keeps its last token until it next asks the store, so it is told
      // now and its socket closed, or the operator who pinned out acts on.
      set({ accessToken: "", isRealtimeAuthSet: false });
      await carbon.realtime.setAuth();
      carbon.realtime.disconnect();
    }
  }));
  return store.current;
}

export const CarbonProvider = ({
  children,
  session
}: PropsWithChildren<{
  session: Partial<AuthSession>;
}>) => {
  const store = useRef<StoreApi<ICarbonStore>>(
    null
  ) as React.MutableRefObject<StoreApi<ICarbonStore> | null>;

  if (!store.current) {
    store.current = createCarbonStore(session.accessToken ?? "");
    // Keep a module-level reference for HMR recovery
    setCarbonHmrStore(store.current);
  }

  const { carbon, setAuthToken } = useStore<StoreApi<ICarbonStore>>(
    store.current!
  );

  const initialLoad = useRef(true);
  const refresh = useFetcher<{}>();

  // An empty token clears the last one: a console terminal nobody is pinned
  // in on must not keep acting as the operator who pinned out.
  useEffect(() => {
    setAuthToken(session.accessToken ?? "");
  }, [carbon, setAuthToken, session.accessToken]);

  // The access token the client holds comes from the shell loader, so only the
  // shell is told to re-run after a refresh. Without that, every loader on the
  // page re-ran each time the tab regained focus.
  const refreshIfDue = (canRefresh: boolean) => {
    // Offline, the reload lands on the browser's error page and the refresh
    // fails into the app's error screen. The "online" listener checks again.
    if (!navigator.onLine) return;

    const expiresAt = session.expiresAt ?? 0;
    const now = Date.now() / 1000;

    if (expiresAt < now) {
      window.location.reload();
      return;
    }

    if (canRefresh && expiresAt - 60 * 10 < now) {
      refresh.submit(null, {
        method: "post",
        action: path.to.refreshSession,
        defaultShouldRevalidate: false
      });
    }
  };

  // Timers are throttled in a background tab, so a tab that comes back may be
  // past the point where the interval below would have refreshed it.
  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") refreshIfDue(true);
    };
    const handleOnline = () => refreshIfDue(true);

    if (isBrowser) {
      document.addEventListener("visibilitychange", handleVisibilityChange);
      window.addEventListener("online", handleOnline);
    }

    return () => {
      if (isBrowser) {
        document.removeEventListener(
          "visibilitychange",
          handleVisibilityChange
        );
        window.removeEventListener("online", handleOnline);
      }
    };
    // oxlint-disable-next-line react/exhaustive-deps -- refreshIfDue reads the latest session
  }, [refresh, session.expiresAt]);

  useInterval(() => {
    refreshIfDue(!initialLoad.current && !!carbon);
    initialLoad.current = false;
  }, 60000); // Check every minute

  return (
    <CarbonContext.Provider value={store.current}>
      {children}
    </CarbonContext.Provider>
  );
};

// SPDX-License-Identifier: LicenseRef-Carbon-Commercial
// Carbon Enterprise file, licensed only under the Carbon Commercial License
// (packages/ee/LICENSE). Not AGPL. Running, modifying, or copying it beyond those terms requires a commercial license.

import { useEffect } from "react";

export type PlaidSession = {
  token: string;
  onSuccess: (publicToken: string | null) => void;
  onExit: (error: unknown) => void;
};

type PlaidHandle = { open: () => void; destroy: () => void };

declare global {
  interface Window {
    Plaid?: { create: (options: PlaidSession) => PlaidHandle };
  }
}

/**
 * Load Plaid's web SDK directly. Its default web OAuth flow keeps the Link
 * token in this tab's memory for both setup and update mode.
 */
export function usePlaidLink(session: PlaidSession | null) {
  useEffect(() => {
    if (!session) return;
    let handle: PlaidHandle | undefined;
    let script: HTMLScriptElement | undefined;
    let closed = false;
    function finish(callback: () => void) {
      if (closed) return;
      closed = true;
      callback();
    }
    const onExit = (error: unknown) => finish(() => session.onExit(error));
    const open = () => {
      if (closed) return;
      try {
        if (!window.Plaid) throw new Error("Plaid Link unavailable");
        handle = window.Plaid.create({
          token: session.token,
          onSuccess: (token) => finish(() => session.onSuccess(token)),
          onExit
        });
        handle.open();
      } catch (error) {
        onExit(error);
      }
    };
    if (window.Plaid) {
      open();
    } else {
      script = document.createElement("script");
      script.src = "https://cdn.plaid.com/link/v2/stable/link-initialize.js";
      script.async = true;
      script.onload = open;
      script.onerror = onExit;
      document.head.appendChild(script);
    }
    return () => {
      closed = true;
      script?.remove();
      handle?.destroy();
    };
  }, [session]);
}

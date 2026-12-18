// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Result } from "@carbon/auth";
import { toastResult } from "@carbon/auth/middleware/flash.client";
import { useEffect } from "react";

let shown = false;

/**
 * Toasts the flash the page load carried, such as "Access Denied" after a
 * typed address the person may not open. `flashClientMiddleware` sees only
 * navigations inside the app, never the first document request.
 */
export function useDocumentFlashToast(result: Result | null | undefined) {
  useEffect(() => {
    if (shown) return;
    shown = true;
    toastResult(result);
  }, [result]);
}

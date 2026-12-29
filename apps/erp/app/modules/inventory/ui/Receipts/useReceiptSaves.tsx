// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { createContext, useContext, useEffect, useRef } from "react";
import type { ReceiptSaveTracker } from "~/modules/inventory/inventory.utils";

/** The receipt editor's saves (`createReceiptSaveTracker`), for every line. */
export const ReceiptSavesContext = createContext<ReceiptSaveTracker | null>(
  null
);

/** The receipt's save tracker; null outside the receipt's lines. */
export function useReceiptSaves() {
  return useContext(ReceiptSavesContext);
}

/**
 * Adds a check to the receipt's save tracker while the component is mounted.
 * `read` returns what the person must resolve first, or null.
 */
export function useReceiptSaveCheck(key: string, read: () => string | null) {
  const saves = useReceiptSaves();
  const latest = useRef(read);
  latest.current = read;
  useEffect(() => saves?.check(key, () => latest.current()), [saves, key]);
}

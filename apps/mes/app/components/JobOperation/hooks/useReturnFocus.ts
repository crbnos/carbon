// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { type RefObject, useRef } from "react";

/**
 * Focus return for a modal that stays mounted and opens from state, not a
 * DialogTrigger: Radix has no trigger to return focus to, and the control that
 * opened it may be gone (an item in a sheet that closed as the modal opened),
 * so focus would fall to <body>. Remembers the opener as the modal opens and
 * returns focus to it, else to `returnFocusRef`. A modal mounted per opening
 * does the same with the opener read at mount (`QuantityModal`).
 */
export function useReturnFocus(returnFocusRef?: RefObject<HTMLElement | null>) {
  const opener = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus: () => {
      opener.current = document.activeElement as HTMLElement | null;
    },
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault();
      const target =
        opener.current?.isConnected && opener.current !== document.body
          ? opener.current
          : returnFocusRef?.current;
      target?.focus();
    }
  };
}

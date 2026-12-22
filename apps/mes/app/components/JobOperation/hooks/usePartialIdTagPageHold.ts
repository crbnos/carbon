// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useEffect, useRef } from "react";
import { holdPageForPartialIdTags } from "#/utils/partialIdTags";

/**
 * Log Completed's hold on its page while a log with tags is sent and its
 * result shown (`holdPageForPartialIdTags`). Released by the dialog, and on
 * unmount whatever happened.
 */
export function usePartialIdTagPageHold() {
  const release = useRef<(() => void) | null>(null);
  useEffect(() => () => release.current?.(), []);
  return {
    hold: () => {
      release.current?.();
      release.current = holdPageForPartialIdTags();
    },
    release: () => {
      release.current?.();
      release.current = null;
    }
  };
}

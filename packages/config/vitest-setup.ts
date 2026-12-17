// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { afterEach, vi } from "vitest";

// A Radix dialog, popover or menu that unmounts gives focus back in a 0 ms
// timer. Each test waits for it, so it runs in that test's DOM: run after the
// file's jsdom has gone, it throws "parameter 1 is not of type 'Event'". A
// busy machine delays the timer past that point.
if (typeof window !== "undefined") {
  afterEach(async () => {
    if (!vi.isFakeTimers()) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  });
}

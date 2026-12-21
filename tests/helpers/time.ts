// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { vi } from "vitest";

/**
 * Runs `work` with `setTimeout` on a fake clock that jumps to the next timer
 * whenever the event loop turns, so a wait (a retry's backoff, the Inngest
 * SDK's or ours) passes at once. Only waits are skipped: a request's deadline
 * is the platform's `AbortSignal.timeout` (`headersWithin` in @carbon/auth),
 * which no fake clock moves, and `Date` and the database's clock stay real.
 */
export async function fastForwarding<T>(work: () => Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.setTimerTickMode("nextTimerAsync");
  try {
    return await work();
  } finally {
    vi.useRealTimers();
  }
}

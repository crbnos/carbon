// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { vi } from "vitest";

const TICK_MS = 5;
const SPEED = 10;

/**
 * Runs `work` with `setTimeout` on a fake clock that moves ten times faster
 * than real time, so a retry's backoff (the Inngest SDK's, or ours) passes in
 * a tenth of it. `Date` stays real, and so does the database's clock.
 *
 * The clock runs fast for `upToMs` of fake time at most, then at real speed:
 * a request's own timeout (postgrest-js arms 25 s on every call) can then fire
 * at most `upToMs` early. It moves until `work` settles; a fake timer left when
 * the real ones come back would never fire.
 */
export async function fastForwarding<T>(
  work: () => Promise<T>,
  { upToMs = 10_000 }: { upToMs?: number } = {}
): Promise<T> {
  const realSetTimeout = globalThis.setTimeout;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  let settled = false;
  const running = work();
  // Settling is watched on the work's own promise, so a refusal is handled
  // while the clock runs and still reaches the caller.
  running.then(
    () => (settled = true),
    () => (settled = true)
  );
  try {
    for (let advanced = 0; !settled;) {
      await new Promise((resolve) => realSetTimeout(resolve, TICK_MS));
      const step = advanced < upToMs ? TICK_MS * SPEED : TICK_MS;
      advanced += step;
      await vi.advanceTimersByTimeAsync(step);
    }
  } finally {
    vi.useRealTimers();
  }
  return running;
}

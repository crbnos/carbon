// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/**
 * Colors for a timer toggle that isn't the big round `PlayButton` /
 * `PauseButton`: green to start, red to pause, the same as those.
 */
export function timerToggleColor(running: boolean) {
  return running
    ? "bg-red-500 text-white hover:bg-red-600"
    : "bg-emerald-500 text-white hover:bg-emerald-600";
}

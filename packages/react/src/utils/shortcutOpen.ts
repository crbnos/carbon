// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/** How long after a shortcut an open still counts as its doing: a route load. */
const SHORTCUT_OPEN_WINDOW_MS = 1000;

let firedAt: number | null = null;
let listening = false;

function forget() {
  firedAt = null;
}

/**
 * Records that a keyboard shortcut ran its action. Every shortcut hook calls
 * it, so a call site never does.
 */
export function markShortcutFired(now: number = performance.now()) {
  firedAt = now;
  if (listening || typeof document === "undefined") return;
  listening = true;
  // A shortcut clicks its button with `click()`, which presses no pointer.
  document.addEventListener("pointerdown", forget, { capture: true });
}

/**
 * True when a keyboard shortcut ran just before, with no pointer press since.
 * What opens then skips its enter and exit animation: motion after a key press
 * reads as lag.
 */
export function openedByShortcut(now: number = performance.now()): boolean {
  return firedAt !== null && now - firedAt <= SHORTCUT_OPEN_WINDOW_MS;
}

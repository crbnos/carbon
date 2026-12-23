// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

/** A box on screen, as `getBoundingClientRect` gives it. */
export type DropBox = {
  top: number;
  left: number;
  right: number;
  bottom: number;
};

/**
 * PURE. The drop place under the pointer: of the places whose box holds it,
 * the smallest, so a row wins over the block it sits in. Null when the pointer
 * is over none, or over an empty one.
 */
export function innermostHit<T extends { box: DropBox }>(
  pointer: { x: number; y: number },
  places: readonly T[]
): T | null {
  let best: T | null = null;
  let bestArea = Infinity;
  for (const place of places) {
    const { top, left, right, bottom } = place.box;
    const area = (right - left) * (bottom - top);
    if (
      area > 0 &&
      pointer.x >= left &&
      pointer.x <= right &&
      pointer.y >= top &&
      pointer.y <= bottom &&
      area <= bestArea
    ) {
      best = place;
      bestArea = area;
    }
  }
  return best;
}

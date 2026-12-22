// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { LabelSize } from "@carbon/utils/labels";

// What fits on a hand-built thermal label (the kanban card, the pick label).
// Their PDF and ZPL read the same layout, so the text is measured once here
// for both, by its count of characters.

/**
 * The average glyph width of ZPL font 0, as a share of the font's height. The
 * layouts measure every format by it: the kanban card's PDF prints in
 * Helvetica, about as wide. The pick label's PDF prints in Inter, whose wide
 * letters can run past this count; react-pdf then cuts the line by its
 * measured width.
 */
const ZPL_FONT_0_GLYPH_WIDTH = 0.55;

/** How many characters fit in `width` at a font `fontSize` high (both in inches); at least one. */
export function charactersThatFit(width: number, fontSize: number): number {
  return Math.max(1, Math.floor(width / (fontSize * ZPL_FONT_0_GLYPH_WIDTH)));
}

/**
 * Whether a label is 3" x 2" or larger, the smallest a text column beside a
 * QR code fits on. 100 x 50 mm passes. Each label states its own rule with it
 * (`canHoldKanbanLabel`, `canHoldPickLabel`).
 */
export function isAtLeast3x2(
  size: Pick<LabelSize, "width" | "height">
): boolean {
  return size.width >= 2.9 && size.height >= 1.9;
}

/** Cut `text` to what fits in `width` at a font `fontSize` high (both in inches). */
export function fitLabelText(
  text: string,
  width: number,
  fontSize: number
): string {
  const max = charactersThatFit(width, fontSize);
  return text.length <= max ? text : `${text.slice(0, max - 3)}...`;
}

/** The largest font from `max` down to `min` that fits `text` on one line. */
export function fitLabelFontSize(
  text: string,
  width: number,
  max: number,
  min: number
): number {
  let size = max;
  while (size > min && charactersThatFit(width, size) < text.length) {
    size = Math.round((size - 0.01) * 100) / 100;
  }
  return size;
}

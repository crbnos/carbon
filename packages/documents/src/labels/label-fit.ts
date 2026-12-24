// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { LabelSize } from "@carbon/utils/labels";

// What fits on a hand-built thermal label (the kanban card, the pick label,
// the partial ID tag). Their PDF and ZPL read the same layout, so the text is
// measured once here for both: by its count of characters, or, where the PDF
// must never cut it, by Helvetica-Bold's widths.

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

/**
 * A text in at most two lines of `width` inches, broken at a space;
 * the second line is cut when the name is longer still. Every other field
 * is one line (`fitLabelText`).
 */
export function wrapLabelText(
  text: string,
  width: number,
  fontSize: number
): string[] {
  const max = charactersThatFit(width, fontSize);
  const name = text.trim();
  if (name.length <= max) return name ? [name] : [];
  const space = name.lastIndexOf(" ", max);
  const cut = space > 0 ? space : max;
  return [
    name.slice(0, cut).trimEnd(),
    fitLabelText(name.slice(cut).trimStart(), width, fontSize)
  ];
}

// Helvetica-Bold's advance widths, in thousandths of the font's height (its
// AFM): the PDF's bold font, as wide as its regular Helvetica or wider, and
// wider than the ZPL's ^A0, so a text that fits the PDF fits both. An average
// glyph would let "200000 MM" past its column, and the PDF would cut its unit.
const HELVETICA_BOLD_WIDTHS: Record<string, number> = {
  " ": 278,
  ".": 278,
  ",": 278,
  "-": 333,
  "/": 278,
  ...Object.fromEntries([..."0123456789"].map((digit) => [digit, 556])),
  A: 722,
  B: 722,
  C: 722,
  D: 722,
  E: 667,
  F: 611,
  G: 778,
  H: 722,
  I: 278,
  J: 556,
  K: 722,
  L: 611,
  M: 833,
  N: 722,
  O: 778,
  P: 667,
  Q: 778,
  R: 722,
  S: 667,
  T: 611,
  U: 722,
  V: 667,
  W: 944,
  X: 667,
  Y: 667,
  Z: 611,
  a: 556,
  b: 611,
  c: 556,
  d: 611,
  e: 556,
  f: 333,
  g: 611,
  h: 611,
  i: 278,
  j: 278,
  k: 556,
  l: 278,
  m: 889,
  n: 611,
  o: 611,
  p: 611,
  q: 611,
  r: 389,
  s: 556,
  t: 333,
  u: 611,
  v: 556,
  w: 778,
  x: 556,
  y: 556,
  z: 500
};
// A glyph not in the table counts as wide as a capital.
const HELVETICA_BOLD_OTHER = 722;

/** `text`'s width in Helvetica-Bold, in multiples of the font's height. */
function helveticaBoldWidth(text: string): number {
  let thousandths = 0;
  for (const char of text) {
    thousandths += HELVETICA_BOLD_WIDTHS[char] ?? HELVETICA_BOLD_OTHER;
  }
  return thousandths / 1000;
}

/**
 * The largest font up to `max`, by 0.01", at which `text` and `reserveEm`
 * ems more fit `width` uncut, measured in Helvetica-Bold, which is at least
 * as wide as Helvetica. It has no floor: a quantity is never cut, and past its
 * column it would print over the QR code. The PDF fits each one-line text
 * with it, so it prints whole what the ZPL prints whole.
 */
export function fitHelveticaBoldFontSize(
  text: string,
  width: number,
  max: number,
  reserveEm = 0
): number {
  const em = helveticaBoldWidth(text) + reserveEm;
  // Whole hundredths, so no step carries float noise into the size.
  for (let hundredths = Math.round(max * 100); hundredths > 1; hundredths--) {
    if ((em * hundredths) / 100 <= width) return hundredths / 100;
  }
  return 0.01;
}

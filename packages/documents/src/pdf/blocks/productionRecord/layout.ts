// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { ID_RUN, ITEM_WORD_CHUNK, splitAfterSeparators } from "../itemText";

export interface ProductionRecordPdfColumn {
  label: string;
  /**
   * `fit`: as wide as its widest value, up to a cap (ids, dates, units,
   * quantities). `fill`: shares the rest of the row by how much text it holds.
   */
  size: "fit" | "fill";
  align?: "left" | "right";
  /** Ids (item, batch, document numbers) break only after their separators. */
  holdsIds?: boolean;
}

export interface ProductionRecordPdfTable {
  title: string;
  columns: ProductionRecordPdfColumn[];
  rows: string[][];
}

// A4 (595pt) less the page's 16pt side padding and the rows' 4pt side padding.
const TABLE_WIDTH = 595 - 2 * 16 - 2 * 4;
export const CELL_GAP = 8;
/**
 * A row taller than a page cannot stay whole (react-pdf clips it), so a row
 * with a cell this long may split across pages; shorter rows never do.
 */
export const UNBREAKABLE_CELL_CHARS = 400;
const BODY_SIZE = 9;
const HEADER_SIZE = 8;
// An id this long always gets the room to print whole.
const SHORT_ID = 14;

// Estimated from Inter's advance widths in ems, rounded up: close enough to
// size a column without measuring glyphs.
function textWidth(text: string, size: number, bold = false): number {
  let ems = 0;
  for (const char of text) {
    if (/[mwMW@%]/.test(char)) ems += 0.86;
    else if (/[A-Z0-9#&]/.test(char)) ems += 0.68;
    else if (/[a-z]/.test(char)) ems += 0.56;
    else if (/[\s.,:;'|!]/.test(char)) ems += 0.3;
    else ems += 0.45;
  }
  return ems * size * (bold ? 1.06 : 1);
}

// The widest piece a cell can wrap to: a word, or for a long id or word, the
// part up to and including its next separator.
function narrowestWidth(text: string, holdsIds: boolean): number {
  const pieces = text
    .split(/\s+/)
    .flatMap((word) =>
      (holdsIds && word.length > SHORT_ID) || word.length > ITEM_WORD_CHUNK
        ? splitAfterSeparators(word).map((piece) =>
            piece.slice(0, holdsIds ? ID_RUN : ITEM_WORD_CHUNK)
          )
        : [word]
    );
  return Math.max(0, ...pieces.map((piece) => textWidth(piece, BODY_SIZE)));
}

export type ProductionRecordColumnLayout = {
  index: number;
  column: ProductionRecordPdfColumn;
  /** Points, the gap to the next column included. */
  width: number;
};

/**
 * A column empty on every row is left out. Spare room goes first to the columns
 * closest to printing every value on one line, then to the `fill` columns.
 */
export function productionRecordColumnLayout(
  table: ProductionRecordPdfTable,
  tableWidth = TABLE_WIDTH
): ProductionRecordColumnLayout[] {
  const kept = table.columns
    .map((column, index) => ({ column, index }))
    .filter(({ index }) =>
      table.rows.some((row) => (row[index] ?? "").trim() !== "")
    );
  const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

  const columns = kept.map(({ column, index }, position) => {
    const gap = position < kept.length - 1 ? CELL_GAP : 0;
    const values = table.rows.map((row) => row[index] ?? "");
    const header = textWidth(column.label.toUpperCase(), HEADER_SIZE, true);
    const min =
      Math.max(
        header,
        ...values.map((v) => narrowestWidth(v, column.holdsIds ?? false))
      ) + gap;
    const max =
      Math.max(header, ...values.map((v) => textWidth(v, BODY_SIZE))) + gap;
    return { column, index, min, max, width: min };
  });

  // Hand out the room in equal shares, smallest need first, so short columns
  // print on one line and the longest text takes the wrapping.
  let room = tableWidth - sum(columns.map((c) => c.min));
  const byNeed = [...columns].sort((a, b) => a.max - a.min - (b.max - b.min));
  byNeed.forEach((c, i) => {
    const give = Math.min(c.max - c.min, room / (byNeed.length - i));
    c.width += Math.max(0, give);
    room -= Math.max(0, give);
  });

  // Too many columns for even their headers: shrink every one alike.
  if (room < 0) {
    const scale = tableWidth / (tableWidth - room);
    for (const c of columns) c.width *= scale;
    room = 0;
  }

  const growers = columns.some((c) => c.column.size === "fill")
    ? columns.filter((c) => c.column.size === "fill")
    : columns;
  const growth = sum(growers.map((c) => c.max));
  for (const c of growers) c.width += (room * c.max) / growth;

  return columns.map(({ column, index, width }) => ({ column, index, width }));
}

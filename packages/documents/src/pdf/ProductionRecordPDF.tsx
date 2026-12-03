// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Text, View } from "@react-pdf/renderer";
import { Fragment } from "react";
import type { Company } from "../types";
import {
  breakIdWord,
  breakLongItemWord,
  ID_RUN,
  ITEM_WORD_CHUNK,
  splitAfterSeparators
} from "./blocks/itemText";
import { useTw } from "./blocks/tw";
import { Header, Template } from "./components";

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

export interface ProductionRecordSignature {
  heading: string;
  name: string;
  date: string;
}

interface ProductionRecordPDFProps {
  company: Company;
  title: string;
  /** Lines printed under the title on the first page; may hold line breaks. */
  subtitle?: string | null;
  documentId: string;
  /** A line under the title that says the version was replaced, printed in bold. */
  notice?: string | null;
  identification: { label: string; value: string }[];
  correctionReason?: string | null;
  sections: ProductionRecordPdfTable[];
  signatures: ProductionRecordSignature[];
}

// The route formats every value.
export const ProductionRecordPDF = ({
  company,
  title,
  subtitle,
  documentId,
  notice,
  identification,
  correctionReason,
  sections,
  signatures
}: ProductionRecordPDFProps) => (
  <Template
    title={title}
    meta={{ author: "Carbon", keywords: "production record", subject: title }}
    footerDocumentId={documentId}
  >
    <Header company={company} title={title} documentSubId={subtitle} />
    <RecordBody
      notice={notice}
      identification={identification}
      correctionReason={correctionReason}
      sections={sections}
      signatures={signatures}
    />
  </Template>
);

// A4 (595pt) less the page's 16pt side padding and the rows' 4pt side padding.
const TABLE_WIDTH = 595 - 2 * 16 - 2 * 4;
const CELL_GAP = 8;
// A row taller than a page cannot stay whole (react-pdf clips it), so a row
// with a cell this long may split across pages; shorter rows never do.
const UNBREAKABLE_CELL_CHARS = 400;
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

const RecordBody = ({
  notice,
  identification,
  correctionReason,
  sections,
  signatures
}: Pick<
  ProductionRecordPDFProps,
  "notice" | "identification" | "correctionReason" | "sections" | "signatures"
>) => {
  const tw = useTw();
  return (
    <View style={tw("flex flex-col text-[9px] text-gray-800")}>
      {notice ? (
        <Text style={tw("mb-4 border border-gray-400 p-2 font-bold")}>
          {notice}
        </Text>
      ) : null}
      <View style={tw("flex flex-col gap-[3px]")}>
        {identification.map((row) => (
          <View key={row.label} style={tw("flex flex-row")}>
            <Text style={tw("w-[110px] pr-2 text-gray-600")}>{row.label}</Text>
            <Text style={tw("flex-1")} hyphenationCallback={breakLongItemWord}>
              {row.value}
            </Text>
          </View>
        ))}
      </View>
      {correctionReason ? (
        <View
          wrap={false}
          style={tw("mt-4 flex flex-col gap-1 border border-gray-300 p-2")}
        >
          <Text style={tw("text-[8px] font-bold uppercase text-gray-600")}>
            Correction reason
          </Text>
          <Text hyphenationCallback={breakLongItemWord}>
            {correctionReason}
          </Text>
        </View>
      ) : null}
      {sections.map((section) => (
        <RecordTable key={section.title} table={section} />
      ))}
      {/* Unbreakable: the sign-off never splits from its caption. */}
      <View wrap={false} style={tw("mt-8 flex flex-row gap-8")}>
        {signatures.map((signature) => (
          <View key={signature.heading} style={tw("w-[240px]")}>
            <Text style={tw("mb-1 font-bold uppercase text-gray-600")}>
              {signature.heading}
            </Text>
            <View style={tw("mb-1 h-[36px] border-b border-gray-400")} />
            <Text style={tw("text-[8px] text-gray-600")}>
              {[signature.name.trim(), signature.date]
                .filter(Boolean)
                .join(" · ")}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
};

// A table's spacing sits above its title, not under the table: react-pdf
// moves a whole View with a bottom margin to the next page rather than split it.
const RecordTable = ({ table }: { table: ProductionRecordPdfTable }) => {
  const tw = useTw();
  const title = (
    <Text style={tw("mb-1 text-[10px] font-bold text-gray-800")}>
      {table.title}
    </Text>
  );
  if (table.rows.length === 0) {
    return (
      <View wrap={false} style={tw("pt-4")}>
        {title}
        <Text style={tw("text-gray-500")}>Nothing recorded.</Text>
      </View>
    );
  }

  const layout = productionRecordColumnLayout(table);
  const cellStyle = (
    { column, width }: ProductionRecordColumnLayout,
    position: number
  ) => ({
    width,
    paddingRight: position < layout.length - 1 ? CELL_GAP : 0,
    textAlign: column.align ?? "left"
  });
  const row = (cells: string[]) => (
    <View
      wrap={cells.some((cell) => cell.length > UNBREAKABLE_CELL_CHARS)}
      style={tw(
        "flex flex-row items-start border-b border-gray-200 px-[4px] py-[4px]"
      )}
    >
      {layout.map((cell, position) => (
        <Text
          key={cell.index}
          style={cellStyle(cell, position)}
          hyphenationCallback={
            cell.column.holdsIds ? breakIdWord : breakLongItemWord
          }
        >
          {cells[cell.index] ?? ""}
        </Text>
      ))}
    </View>
  );

  return (
    <>
      {/* Goes to the next page unless the header and a row fit under it. It
          must not be its parent's first child, or react-pdf never moves it. */}
      <View wrap={false} minPresenceAhead={56} style={tw("pt-4")}>
        {title}
      </View>
      <View>
        {/* Fixed: it repeats on every page the table runs onto. */}
        <View
          fixed
          style={tw(
            "flex flex-row border-t border-b border-gray-300 px-[4px] py-[4px] text-[8px] font-bold uppercase text-gray-600"
          )}
        >
          {layout.map((cell, position) => (
            <Text key={cell.index} style={cellStyle(cell, position)}>
              {cell.column.label}
            </Text>
          ))}
        </View>
        {table.rows.map((cells, rowIndex) => (
          <Fragment key={rowIndex}>{row(cells)}</Fragment>
        ))}
      </View>
    </>
  );
};

export default ProductionRecordPDF;

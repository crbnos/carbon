// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Text, View } from "@react-pdf/renderer";
import { Fragment } from "react";
import {
  type DocumentBlock,
  makeText,
  productionRecordTexts,
  type TextEntry
} from "../../../template";
import { breakIdWord, breakLongItemWord } from "../itemText";
import { useTw } from "../tw";
import {
  CELL_GAP,
  type ProductionRecordColumnLayout,
  type ProductionRecordPdfTable,
  productionRecordColumnLayout,
  UNBREAKABLE_CELL_CHARS
} from "./layout";
import {
  PRODUCTION_RECORD_TABLE_BLOCKS,
  type ProductionRecordPdfData
} from "./types";

/** One of the record's five tables, with the columns its texts do not hide. */
export function RecordTableBlock({
  block,
  data
}: {
  block: DocumentBlock;
  data: ProductionRecordPdfData;
}) {
  if (!Object.hasOwn(PRODUCTION_RECORD_TABLE_BLOCKS, block.type)) return null;
  const type = block.type as keyof typeof PRODUCTION_RECORD_TABLE_BLOCKS;
  const source = data.tables[PRODUCTION_RECORD_TABLE_BLOCKS[type]];
  const t = makeText(
    productionRecordTexts[type] as readonly TextEntry[],
    block,
    data.vars
  );
  const kept = source.columns
    .map((column, index) => ({ column, index }))
    .filter(({ column }) => t.shows(column.key));
  const table: ProductionRecordPdfTable = {
    title: `${data.sectionNumbers[block.id]}. ${t("heading")}`,
    columns: kept.map(({ column: { key, ...column } }) => ({
      ...column,
      label: t(key)
    })),
    rows: source.rows.map((cells) =>
      kept.map(({ index }) => cells[index] ?? "")
    )
  };
  return <RecordTable table={table} nothing={t("nothing")} />;
}

// A table's spacing sits above its title, not under the table: react-pdf
// moves a whole View with a bottom margin to the next page rather than split it.
const RecordTable = ({
  table,
  nothing
}: {
  table: ProductionRecordPdfTable;
  nothing: string;
}) => {
  const tw = useTw();
  const title = (
    <Text style={tw("mb-1 text-[10px] font-bold text-gray-800")}>
      {table.title}
    </Text>
  );
  if (table.rows.length === 0) {
    return (
      <View wrap={false} style={tw("pt-4 text-[9px] text-gray-800")}>
        {title}
        <Text style={tw("text-gray-500")}>{nothing}</Text>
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
      <View style={tw("text-[9px] text-gray-800")}>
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

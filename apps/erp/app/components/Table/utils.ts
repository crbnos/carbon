// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { ColumnDef } from "@tanstack/react-table";
import type { ServerExportLinks } from "./types";

export function getAccessorKey<T>(columnDef: ColumnDef<T, unknown>) {
  return "accessorKey" in columnDef
    ? columnDef?.accessorKey.toString()
    : undefined;
}

/**
 * Whether the server can sort the list by this column. Cursor paging compares
 * the sort value inside one table, so a sort on another table's column
 * (`table.column`) is off, as is a column that opts out with
 * `enableSorting: false` (for example a value the list's view does not have).
 */
export function isServerSortable<T>(columnDef: ColumnDef<T, unknown>) {
  const accessorKey = getAccessorKey(columnDef);
  if (!accessorKey) return false;
  if (columnDef.enableSorting === false) return false;
  const sortKey = columnDef.meta?.sortBy ?? accessorKey;
  return !sortKey.includes(".");
}

/**
 * A column's display name: a non-empty string header, else `meta.filterHeader`
 * (the label JSX-header columns carry). The CSV heading and the accessible name
 * of a cell's inline editor both come from here.
 */
export function getColumnLabel<T>(
  columnDef: ColumnDef<T, unknown>
): string | undefined {
  const header = columnDef.header;
  if (typeof header === "string" && header.length > 0) return header;
  return columnDef.meta?.filterHeader;
}

export interface ColumnMaps<T> {
  // accessorKey (or column id for display columns) -> header label
  accessors: Record<string, string>;
  // export key -> function returning the CSV value for the full row
  exportValues: Record<string, (row: T) => unknown>;
  // server sort key (`meta.sortBy ?? accessorKey`) -> header label
  sortKeyToLabel: Record<string, string>;
  // export keys flagged `meta.exportOnly` — rendered nowhere in the grid but
  // still emitted to CSV. Table.tsx force-hides these columns.
  exportOnlyColumns: string[];
}

/**
 * Derives every column-driven map the table header needs: CSV column headings,
 * per-column export overrides, and the sort-key -> label lookup used by the sort
 * UI. A column's accessorKey drives value + filter, but sort (meta.sortBy) and
 * export (meta.exportValue) can each point at a different field.
 */
export function buildColumnMaps<T>(
  columns: ColumnDef<T, unknown>[]
): ColumnMaps<T> {
  const accessors: Record<string, string> = {};
  const exportValues: Record<string, (row: T) => unknown> = {};
  const sortKeyToLabel: Record<string, string> = {};
  const exportOnlyColumns: string[] = [];

  for (const column of columns) {
    const accessorKey = getAccessorKey(column);
    // '_' is the nested-path separator for editable cells (`rowEdits.ts`).
    // Custom-field columns are read-only and keyed by a generated id that may
    // contain '_', so they are exempt.
    if (
      accessorKey?.includes("_") &&
      !accessorKey.startsWith("customFields->>")
    ) {
      throw new Error(`Invalid accessorKey ${accessorKey}. Cannot contain '_'`);
    }

    const stringHeader =
      typeof column.header === "string" ? column.header : undefined;
    const exportValue = column.meta?.exportValue;
    const exportKey = accessorKey ?? column.id;

    // CSV heading: a non-empty string header wins, then filterHeader (covers
    // JSX-header and blank-header columns), then a (possibly empty) string
    // header — never invents a heading for a JSX header that lacks filterHeader.
    const exportLabel = getColumnLabel(column) ?? stringHeader;

    const includeInExport =
      (!!accessorKey && stringHeader !== undefined) || !!exportValue;
    if (includeInExport && exportKey && exportLabel !== undefined) {
      accessors[exportKey] = exportLabel;
    }

    if (exportValue && exportKey) {
      exportValues[exportKey] = exportValue;
    }

    if (column.meta?.exportOnly && exportKey) {
      exportOnlyColumns.push(exportKey);
    }

    // Sort picker stays keyed on string-header columns only, so JSX-header
    // columns (e.g. MRP week columns with a filterHeader) never flood it.
    if (accessorKey && stringHeader !== undefined && isServerSortable(column)) {
      const sortKey = column.meta?.sortBy ?? accessorKey;
      sortKeyToLabel[sortKey] = stringHeader;
    }
  }

  return { accessors, exportValues, sortKeyToLabel, exportOnlyColumns };
}

/**
 * The columns a CSV export should emit, in the current view's order. A column
 * id doubles as its data accessor key; ids absent from columnAccessors
 * (selection, expand, actions) are dropped.
 */
export function selectExportColumns(args: {
  columnAccessors: Record<string, string>;
  columnOrder: string[];
  columnVisibility: Record<string, boolean>;
  exportOnlyColumns: string[];
}): string[] {
  const { columnAccessors, columnOrder, columnVisibility, exportOnlyColumns } =
    args;

  // A saved view stores the column order from when it was saved, so it omits
  // export-only columns added since. They render nowhere in the grid, so the
  // user can never reorder them back in — append any the stored order missed
  // rather than silently dropping them from the export.
  const order = columnOrder.length
    ? [
        ...columnOrder,
        ...exportOnlyColumns.filter((id) => !columnOrder.includes(id))
      ]
    : Object.keys(columnAccessors);

  return order.filter(
    (id) =>
      id in columnAccessors &&
      // Export-only columns export regardless of grid visibility; everything
      // else follows the visible-in-the-current-view rule.
      (exportOnlyColumns.includes(id) || columnVisibility[id] !== false)
  );
}

/** Keep the list's query and active view columns, but always start at row one. */
export function serverExportLinks(args: {
  search: string;
  urls: ServerExportLinks;
  columns: { key: string; label: string }[];
}): ServerExportLinks {
  const params = new URLSearchParams(args.search);
  params.delete("after");
  params.delete("count");
  params.set("columns", JSON.stringify(args.columns));
  const query = params.toString();
  return {
    csv: `${args.urls.csv}?${query}`,
    xlsx: `${args.urls.xlsx}?${query}`
  };
}

/**
 * A column that exists only to add a field to the CSV — never rendered in the
 * grid (Table force-hides `exportOnly`). `header` is blank so the column stays
 * out of the visibility menu; the CSV heading comes from `filterHeader`.
 */
export function exportOnlyColumn<T>(opts: {
  // Column id, doubles as the export key. Cannot contain '_' (buildColumnMaps).
  id: string;
  // Already-translated heading, e.g. t`Item Name`.
  header: string;
  value: (row: T) => string | number | boolean | null | undefined;
}): ColumnDef<T, unknown> {
  return {
    id: opts.id,
    header: "",
    cell: () => null,
    meta: {
      exportOnly: true,
      filterHeader: opts.header,
      exportValue: opts.value
    }
  };
}

/**
 * True when every row has an id in `idColumn` and no two rows share it. The
 * Table then keys rows by it, so selection and expansion follow the row when
 * pages are appended or rows move. A list that repeats an id keeps index keys.
 */
export function hasUniqueRowIds(
  rows: readonly unknown[],
  idColumn = "id"
): boolean {
  const seen = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row !== "object" || !(idColumn in row)) return false;
    const id = (row as Record<string, unknown>)[idColumn];
    if (id === null || id === undefined) return false;
    const key = String(id);
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

/** What one loaded data row draws in the table body. */
export type BodyRowShape = {
  /** It starts a group whose header row is drawn above it. */
  groupHeader: boolean;
  /** Its group is collapsed, so the row itself is not drawn. */
  hidden: boolean;
  /** Its expanded row is drawn below it. */
  expanded: boolean;
};

/**
 * Where each data row's drawn rows sit in the table body, for `aria-rowindex`.
 * A data row draws up to three rows (its group header, itself, its expanded
 * row), so the virtual index alone puts every row after an expanded one or a
 * group header at the wrong number. `starts[i]` is the 0-based body position
 * of data row i's first drawn row; `total` counts every drawn body row.
 */
export function bodyRowPositions(rows: readonly BodyRowShape[]): {
  starts: number[];
  total: number;
} {
  const starts: number[] = [];
  let position = 0;
  for (const row of rows) {
    starts.push(position);
    if (row.groupHeader) position += 1;
    if (!row.hidden) position += row.expanded ? 2 : 1;
  }
  return { starts, total: position };
}

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { PassThrough } from "node:stream";
import { buffer } from "node:stream/consumers";
import { setImmediate } from "node:timers/promises";
import { CSV_CONTENT_TYPE, encodeCsvTable } from "@carbon/files/csv";
import { parseDate } from "@internationalized/date";
import ExcelJS from "exceljs";
import { z } from "zod";
import { REPORT_EXPORT_LIMIT } from "~/modules/accounting/accounting.utils";

/** How a column is written: the cell's type, its value and whether the Excel
 *  totals row adds it up. */
export type ReportExportColumn<Row> = {
  type: "text" | "date" | "number" | "percent" | "money";
  value: (row: Row) => string | number | null;
  total?: boolean;
};

export type ReportExportColumns<Row> = Record<string, ReportExportColumn<Row>>;

const requestedColumnsValidator = z
  .array(
    z.object({
      key: z.string().min(1).max(120),
      label: z.string().min(1).max(120)
    })
  )
  .min(1)
  .max(80);

/**
 * The columns a download asked for, in the table's order and the user's
 * language. A column the report does not have is refused, not dropped.
 */
export function requestedExportColumns<Row>(
  param: string | null,
  columns: ReportExportColumns<Row>
): (ReportExportColumn<Row> & { label: string })[] {
  let raw: unknown;
  try {
    raw = JSON.parse(param ?? "null");
  } catch {
    throw new Response("Invalid export columns", { status: 400 });
  }
  const parsed = requestedColumnsValidator.safeParse(raw);
  if (
    !parsed.success ||
    new Set(parsed.data.map(({ key }) => key)).size !== parsed.data.length ||
    parsed.data.some(({ key }) => !Object.hasOwn(columns, key))
  ) {
    throw new Response("Invalid export columns", { status: 400 });
  }
  return parsed.data.map(({ key, label }) => ({ ...columns[key]!, label }));
}

const EXCEL_EPOCH = parseDate("1899-12-30");

/** A number keeps Excel's general format: a quantity has up to five decimals. */
const EXCEL_FORMATS: Partial<
  Record<ReportExportColumn<unknown>["type"], string>
> = {
  date: "yyyy-mm-dd",
  percent: "0.00%",
  money: "#,##0.00;[Red](#,##0.00)"
};

/** Rows written before other requests get a turn. */
const ROWS_PER_TURN = 1_000;

/**
 * The report as an Excel file: typed cells, and a totals row of formulas. Rows
 * are written out in turns, so a download at the limit does not hold up the
 * server's other requests.
 */
export async function reportWorkbook<Row>(
  sheetName: string,
  rows: Row[],
  columns: (ReportExportColumn<Row> & { label: string })[]
): Promise<Uint8Array<ArrayBuffer>> {
  const output = new PassThrough();
  const file = buffer(output);
  const workbook = new ExcelJS.stream.xlsx.WorkbookWriter({
    stream: output,
    useStyles: true
  });
  const sheet = workbook.addWorksheet(sheetName, {
    views: [{ state: "frozen", ySplit: 1 }]
  });
  sheet.columns = columns.map(({ label, type }) => ({
    header: label,
    width: Math.max(14, Math.min(28, label.length + 2)),
    style: { numFmt: EXCEL_FORMATS[type] }
  }));
  const lastRow = rows.length + 1;
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: lastRow, column: columns.length }
  };
  const header = sheet.getRow(1);
  header.font = { bold: true };
  header.fill = {
    type: "pattern",
    pattern: "solid",
    fgColor: { argb: "FFE8E8E8" }
  };
  header.commit();
  for (const [index, row] of rows.entries()) {
    sheet
      .addRow(
        columns.map(({ type, value }) => {
          const cell = value(row);
          return type === "date" && typeof cell === "string"
            ? parseDate(cell).compare(EXCEL_EPOCH)
            : cell;
        })
      )
      .commit();
    if ((index + 1) % ROWS_PER_TURN === 0) await setImmediate();
  }
  if (rows.length > 0 && columns.some(({ total }) => total)) {
    const totals = sheet.addRow(
      columns.map(({ total, value }, index) => {
        if (!total) return index === 0 ? "Total" : null;
        const letter = sheet.getColumn(index + 1).letter;
        return {
          formula: `SUM(${letter}2:${letter}${lastRow})`,
          result: rows.reduce((sum, row) => sum + Number(value(row) ?? 0), 0)
        };
      })
    );
    totals.font = { bold: true };
    totals.eachCell({ includeEmpty: true }, (cell) => {
      cell.border = { top: { style: "thin" } };
    });
    totals.commit();
  }
  await workbook.commit();
  return new Uint8Array(await file);
}

/**
 * The download of a close report: every row of the period that matches, with
 * the columns on screen. Past the row limit it is refused, never cut short.
 */
export async function reportDownload<Row>(
  request: Request,
  format: "csv" | "xlsx",
  report: {
    /** The file's name, before its period. */
    fileName: string;
    sheetName: string;
    period: { startDate: string; endDate: string };
    rows: Row[];
    columns: ReportExportColumns<Row>;
  }
): Promise<Response> {
  const { rows, period } = report;
  const columns = requestedExportColumns(
    new URL(request.url).searchParams.get("columns"),
    report.columns
  );
  if (rows.length > REPORT_EXPORT_LIMIT) {
    throw new Response(
      `A download holds up to ${REPORT_EXPORT_LIMIT.toLocaleString("en")} rows and this report has ${rows.length.toLocaleString("en")}. Choose a shorter period or add a filter.`,
      { status: 413 }
    );
  }
  const fileName = `${report.fileName}-${period.startDate}-to-${period.endDate}.${format}`;
  const body =
    format === "csv"
      ? encodeCsvTable(
          columns.map(({ label }) => label),
          rows.map((row) => columns.map(({ value }) => value(row)))
        )
      : await reportWorkbook(report.sheetName, rows, columns);
  return new Response(body, {
    headers: {
      "Content-Type":
        format === "csv"
          ? CSV_CONTENT_TYPE
          : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${fileName}"`
    }
  });
}

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import ExcelJS from "exceljs";
import { describe, expect, it } from "vitest";
import {
  type ReportExportColumns,
  reportDownload,
  requestedExportColumns
} from "./report-export.server";

type Line = { document: string; posted: string; total: number; rate: number };

const columns: ReportExportColumns<Line> = {
  document: { type: "text", value: (row) => row.document },
  posted: { type: "date", value: (row) => row.posted },
  total: { type: "money", value: (row) => row.total, total: true },
  rate: { type: "percent", value: (row) => row.rate }
};
const rows: Line[] = [
  { document: "INV-1", posted: "2026-03-02", total: 100.25, rate: 0.1 },
  { document: "INV-1", posted: "2026-04-01", total: -40, rate: 0 }
];
const period = { startDate: "2026-03-01", endDate: "2026-04-30" };
const asked = (keys: string[]) =>
  JSON.stringify(keys.map((key) => ({ key, label: key.toUpperCase() })));

const download = (format: "csv" | "xlsx", keys: string[], lines = rows) =>
  reportDownload(
    new Request(
      `https://erp.test/report?columns=${encodeURIComponent(asked(keys))}`
    ),
    format,
    {
      fileName: "sales-detail",
      sheetName: "Sales",
      period,
      rows: lines,
      columns
    }
  );

async function refusal(promise: Promise<unknown>) {
  const thrown = await promise.then(
    () => null,
    (error: unknown) => error
  );
  if (!(thrown instanceof Response)) throw new Error("nothing was refused");
  return { status: thrown.status, message: await thrown.text() };
}

describe("a close report's download", () => {
  it("holds the columns asked for, in their order and language", async () => {
    const response = await download("csv", ["total", "document"]);
    expect(response.headers.get("Content-Disposition")).toBe(
      'attachment; filename="sales-detail-2026-03-01-to-2026-04-30.csv"'
    );
    expect((await response.text()).split("\r\n")).toEqual([
      "TOTAL,DOCUMENT",
      "100.25,INV-1",
      "-40,INV-1"
    ]);
  });

  it("types the cells in Excel and adds up the money", async () => {
    const response = await download("xlsx", [
      "document",
      "posted",
      "total",
      "rate"
    ]);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await response.arrayBuffer());
    const sheet = workbook.getWorksheet("Sales")!;
    expect(sheet.getRow(2).getCell(2).value).toEqual(
      new Date("2026-03-02T00:00:00Z")
    );
    expect(sheet.getRow(2).getCell(3).value).toBe(100.25);
    expect(sheet.getRow(4).getCell(1).value).toBe("Total");
    expect(sheet.getRow(4).getCell(3).value).toEqual({
      formula: "SUM(C2:C3)",
      result: 60.25
    });
    // A share is not added up.
    expect(sheet.getRow(4).getCell(4).value).toBeNull();
  });

  it("writes no totals row when nothing matches", async () => {
    const response = await download("xlsx", ["document", "total"], []);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(await response.arrayBuffer());
    expect(workbook.getWorksheet("Sales")!.rowCount).toBe(1);
  });

  it("is refused past the row limit, never cut short", async () => {
    const tooMany = Array.from({ length: 100_001 }, () => rows[0]!);
    expect(await refusal(download("csv", ["total"], tooMany))).toEqual({
      status: 413,
      message:
        "A download holds up to 100,000 rows and this report has 100,001. Choose a shorter period or add a filter."
    });
  });

  it.each([
    ["no columns", null],
    ["text that is not JSON", "total"],
    ["a column the report does not have", asked(["total", "cost"])],
    ["a name every object has", asked(["constructor"])],
    ["a column twice", asked(["total", "total"])]
  ])("refuses %s", (_case, param) => {
    expect(() => requestedExportColumns(param, columns)).toThrow();
  });
});

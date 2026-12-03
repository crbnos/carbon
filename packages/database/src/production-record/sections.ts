// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type {
  ProductionRecordOutputLot,
  ProductionRecordStatus,
  ProductionRecordV1
} from "./types";

/**
 * The English label of a header field, a section or a column. The page maps
 * each one to a translation, so a new label fails the page's type check.
 */
export type ProductionRecordLabel =
  | "Company"
  | "Address"
  | "Tax ID"
  | "VAT Number"
  | "Job"
  | "Item"
  | "Quantity"
  | "Location"
  | "Start Date"
  | "End Date"
  | "Duration"
  | "Materials"
  | "Steps"
  | "Scrap"
  | "Output"
  | "Purchase Documents"
  | "Step"
  | "Description"
  | "Batch or Serial"
  | "Unit"
  | "First Date"
  | "People"
  | "Equipment"
  | "Date"
  | "Reason"
  | "Storage Unit"
  | "Receipt"
  | "Purchase Order";

/** `id` holds item, batch and document numbers, which wrap inside a narrow cell. */
export type ProductionRecordFormat =
  | "text"
  | "id"
  | "date"
  | "quantity"
  | "days"
  | "list";

export type ProductionRecordValue = string | number | string[] | null;

export type ProductionRecordField = {
  label: ProductionRecordLabel;
  format: ProductionRecordFormat;
  value: ProductionRecordValue;
  unit?: string | null;
};

export const PRODUCTION_RECORD_CSV_COLUMNS = [
  "jobId",
  "version",
  "status",
  "section",
  "row",
  "date",
  "step",
  "item",
  "description",
  "batch",
  "unit",
  "quantity",
  "reason",
  "people",
  "equipment",
  "receipt",
  "purchaseOrder",
  "storageUnit",
  "field",
  "value"
] as const;

export type ProductionRecordCsvColumn =
  (typeof PRODUCTION_RECORD_CSV_COLUMNS)[number];

export type ProductionRecordCsvRow = Record<
  ProductionRecordCsvColumn,
  string | number
>;

/** What a column holds: the PDF sizes it by this, the CSV writes it to `csv`. */
export type ProductionRecordColumnKey =
  | "date"
  | "step"
  | "item"
  | "description"
  | "batch"
  | "unit"
  | "quantity"
  | "reason"
  | "people"
  | "equipment"
  | "materials"
  | "storageUnit"
  | "receipt"
  | "purchaseOrder";

export type ProductionRecordColumn = {
  key: ProductionRecordColumnKey;
  csv: ProductionRecordCsvColumn;
  label: ProductionRecordLabel;
  format: ProductionRecordFormat;
};

export type ProductionRecordSection = {
  title: ProductionRecordLabel;
  csvSection: "Materials" | "Steps" | "Scrap" | "Output" | "Purchases";
  columns: ProductionRecordColumn[];
  rows: ProductionRecordValue[][];
};

/** The header's fields; the job's custom fields follow them. */
export function productionRecordHeader(
  record: ProductionRecordV1
): ProductionRecordField[] {
  const { company, job } = record;
  const ifSet = (
    label: ProductionRecordLabel,
    value: string | null
  ): ProductionRecordField[] =>
    value?.trim() ? [{ label, format: "text", value }] : [];
  return [
    { label: "Company", format: "text", value: company.name },
    ...ifSet("Address", company.address.join(", ")),
    ...ifSet("Tax ID", company.taxId),
    ...ifSet("VAT Number", company.vatNumber),
    { label: "Job", format: "id", value: job.jobId },
    {
      label: "Item",
      format: "text",
      value: [job.item, job.itemName].filter(Boolean).join(" ")
    },
    {
      label: "Quantity",
      format: "quantity",
      value: job.quantity,
      unit: job.unit
    },
    { label: "Location", format: "text", value: job.location },
    { label: "Start Date", format: "date", value: job.startDate },
    { label: "End Date", format: "date", value: job.endDate },
    { label: "Duration", format: "days", value: job.durationDays }
  ];
}

type ColumnOf<Row> = ProductionRecordColumn & {
  value: (row: Row) => ProductionRecordValue;
};

// The CSV column is the key, except where `csv` names another one.
function column<Row>(
  key: ProductionRecordColumnKey & ProductionRecordCsvColumn,
  label: ProductionRecordLabel,
  format: ProductionRecordFormat,
  value: (row: Row) => ProductionRecordValue
): ColumnOf<Row>;
function column<Row>(
  key: ProductionRecordColumnKey,
  label: ProductionRecordLabel,
  format: ProductionRecordFormat,
  value: (row: Row) => ProductionRecordValue,
  csv: ProductionRecordCsvColumn
): ColumnOf<Row>;
function column<Row>(
  key: ProductionRecordColumnKey,
  label: ProductionRecordLabel,
  format: ProductionRecordFormat,
  value: (row: Row) => ProductionRecordValue,
  csv: ProductionRecordCsvColumn = key as ProductionRecordCsvColumn
): ColumnOf<Row> {
  return { key, csv, label, format, value };
}

function section<Row>(
  title: ProductionRecordLabel,
  csvSection: ProductionRecordSection["csvSection"],
  rows: Row[],
  columns: ColumnOf<Row>[]
): ProductionRecordSection {
  return {
    title,
    csvSection,
    columns: columns.map(({ key, csv, label, format }) => ({
      key,
      csv,
      label,
      format
    })),
    rows: rows.map((row) => columns.map((c) => c.value(row)))
  };
}

/** The record's tables, which the page, the PDF and the CSV all render. */
export function productionRecordSections(
  record: ProductionRecordV1
): ProductionRecordSection[] {
  const { job, output } = record;
  // Untracked output has no lot: one row with the date and the good quantity.
  const lots: ProductionRecordOutputLot[] =
    output.lots.length > 0
      ? output.lots
      : [{ batch: null, storageUnit: null, quantity: output.quantity }];
  return [
    section("Materials", "Materials", record.materials, [
      column("step", "Step", "text", (m) => m.step),
      column("item", "Item", "id", (m) => m.item),
      column("description", "Description", "text", (m) => m.description),
      column("batch", "Batch or Serial", "id", (m) => m.batch),
      column("unit", "Unit", "text", (m) => m.unit),
      column("quantity", "Quantity", "quantity", (m) => m.quantity)
    ]),
    section("Steps", "Steps", record.steps, [
      column("step", "Step", "text", (s) => s.step),
      column("date", "First Date", "date", (s) => s.firstDate),
      column("people", "People", "list", (s) => s.people),
      column("equipment", "Equipment", "list", (s) => s.equipment),
      column(
        "materials",
        "Materials",
        "list",
        (s) => s.materials,
        "description"
      )
    ]),
    section("Scrap", "Scrap", record.scrap, [
      column("date", "Date", "date", (s) => s.date),
      column("step", "Step", "text", (s) => s.step),
      column("item", "Item", "id", (s) => s.item),
      column("description", "Description", "text", (s) => s.description),
      column("batch", "Batch or Serial", "id", (s) => s.batch),
      column("reason", "Reason", "text", (s) => s.reason),
      column("unit", "Unit", "text", (s) => s.unit),
      column("quantity", "Quantity", "quantity", (s) => s.quantity)
    ]),
    section("Output", "Output", lots, [
      column("date", "Date", "date", () => output.completedDate),
      column("item", "Item", "id", () => job.item),
      column("description", "Description", "text", () => job.itemName),
      column("batch", "Batch or Serial", "id", (lot) => lot.batch),
      column("storageUnit", "Storage Unit", "text", (lot) => lot.storageUnit),
      column("unit", "Unit", "text", () => output.unit),
      column("quantity", "Quantity", "quantity", (lot) => lot.quantity)
    ]),
    section("Purchase Documents", "Purchases", record.purchases, [
      column("item", "Item", "id", (p) => p.item),
      column("description", "Description", "text", (p) => p.description),
      column("batch", "Batch or Serial", "id", (p) => p.batch),
      column("receipt", "Receipt", "id", (p) => p.receipt),
      column("purchaseOrder", "Purchase Order", "id", (p) => p.purchaseOrder)
    ])
  ];
}

export function productionRecordCsvRows(
  record: ProductionRecordV1,
  meta: { version: number | null; status: ProductionRecordStatus | "Live" }
): ProductionRecordCsvRow[] {
  const toRow = (
    section: string,
    row: number,
    values: Partial<Record<ProductionRecordCsvColumn, ProductionRecordValue>>
  ): ProductionRecordCsvRow => {
    const csvRow = Object.fromEntries(
      PRODUCTION_RECORD_CSV_COLUMNS.map((column) => [column, ""])
    ) as ProductionRecordCsvRow;
    for (const column of PRODUCTION_RECORD_CSV_COLUMNS) {
      const value = values[column];
      if (value !== null && value !== undefined) {
        csvRow[column] = Array.isArray(value) ? value.join("; ") : value;
      }
    }
    csvRow.jobId = record.job.jobId;
    csvRow.version = meta.version ?? "";
    csvRow.status = meta.status;
    csvRow.section = section;
    csvRow.row = row;
    return csvRow;
  };

  const { job } = record;
  return [
    toRow("Job", 1, {
      date: job.endDate,
      item: job.item,
      description: job.itemName,
      unit: job.unit,
      quantity: job.quantity
    }),
    ...job.customFields.map((f, i) =>
      toRow("Custom Fields", i + 1, { field: f.name, value: f.value })
    ),
    ...productionRecordSections(record).flatMap(
      ({ csvSection, columns, rows }) =>
        rows.map((cells, i) =>
          toRow(
            csvSection,
            i + 1,
            Object.fromEntries(columns.map((c, j) => [c.csv, cells[j]]))
          )
        )
    )
  ];
}

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import type { Database } from "@carbon/database";
import {
  type ProductionReportException,
  type ProductionReportItem,
  type ProductionReportJob,
  type ProductionReportLine,
  wipMovementColumns,
  wipMovements
} from "~/modules/accounting/accounting.utils";
import { reportData, resolveCloseReportRequest } from "./close-report.server";
import {
  type ReportExportColumns,
  reportDownload
} from "./report-export.server";

/** A released job is stored as Ready; the app shows it as Released. */
const jobStatusLabel = (
  status: Database["public"]["Enums"]["jobStatus"] | null
) => (status === "Ready" ? "Released" : status);

const JOB_COLUMNS: ReportExportColumns<ProductionReportJob> = {
  jobId: { type: "text", value: (row) => row.jobNumber ?? "Not on a Job" },
  status: { type: "text", value: (row) => jobStatusLabel(row.status) },
  itemId: { type: "text", value: (row) => row.itemReadableId },
  itemName: { type: "text", value: (row) => row.itemName },
  itemPostingGroupId: {
    type: "text",
    value: (row) => row.itemPostingGroupName
  },
  customerId: { type: "text", value: (row) => row.customerName },
  salesOrderNumber: { type: "text", value: (row) => row.salesOrderNumber },
  locationId: { type: "text", value: (row) => row.locationName },
  quantityReceived: { type: "number", value: (row) => row.quantityReceived },
  quantityScrapped: { type: "number", value: (row) => row.quantityScrapped },
  unitOfMeasure: { type: "text", value: (row) => row.unitOfMeasureCode },
  openingWip: { type: "money", value: (row) => row.openingWip, total: true },
  ...Object.fromEntries(
    wipMovements.map((movement) => {
      const key = wipMovementColumns[movement];
      return [
        key,
        {
          type: "money" as const,
          value: (row: ProductionReportJob) => row[key],
          total: true
        }
      ];
    })
  ),
  closingWip: { type: "money", value: (row) => row.closingWip, total: true },
  completedDate: { type: "date", value: (row) => row.completedDate },
  lastActivityDate: { type: "date", value: (row) => row.lastActivityDate },
  daysSinceLastActivity: {
    type: "number",
    value: (row) => row.daysSinceLastActivity
  }
};

const ITEM_COLUMNS: ReportExportColumns<ProductionReportItem> = {
  itemId: { type: "text", value: (row) => row.itemReadableId },
  itemName: { type: "text", value: (row) => row.itemName },
  itemPostingGroupId: {
    type: "text",
    value: (row) => row.itemPostingGroupName
  },
  accountId: { type: "text", value: (row) => row.accountNumber },
  accountName: { type: "text", value: (row) => row.accountName },
  unitOfMeasure: { type: "text", value: (row) => row.unitOfMeasureCode },
  quantityConsumed: { type: "number", value: (row) => row.quantityConsumed },
  costConsumed: {
    type: "money",
    value: (row) => row.costConsumed,
    total: true
  },
  quantityProduced: { type: "number", value: (row) => row.quantityProduced },
  costProduced: { type: "money", value: (row) => row.costProduced, total: true }
};

const LINE_COLUMNS: ReportExportColumns<ProductionReportLine> = {
  postingDate: { type: "date", value: (row) => row.postingDate },
  workDate: { type: "date", value: (row) => row.workDate },
  journalNumber: { type: "text", value: (row) => row.journalNumber },
  movement: { type: "text", value: (row) => row.movement },
  jobId: { type: "text", value: (row) => row.jobNumber },
  jobStatus: { type: "text", value: (row) => jobStatusLabel(row.jobStatus) },
  jobItemId: { type: "text", value: (row) => row.jobItemReadableId },
  itemId: { type: "text", value: (row) => row.itemReadableId },
  itemName: { type: "text", value: (row) => row.itemName },
  itemPostingGroupId: {
    type: "text",
    value: (row) => row.itemPostingGroupName
  },
  operation: { type: "text", value: (row) => row.operation },
  employeeId: { type: "text", value: (row) => row.employeeName },
  customerId: { type: "text", value: (row) => row.customerName },
  locationId: { type: "text", value: (row) => row.locationName },
  description: { type: "text", value: (row) => row.description },
  quantity: { type: "number", value: (row) => row.quantity },
  amount: { type: "money", value: (row) => row.amount, total: true }
};

const EXCEPTION_COLUMNS: ReportExportColumns<ProductionReportException> = {
  date: { type: "date", value: (row) => row.date },
  type: { type: "text", value: (row) => row.type },
  jobId: { type: "text", value: (row) => row.jobNumber },
  itemId: { type: "text", value: (row) => row.itemReadableId },
  itemName: { type: "text", value: (row) => row.itemName },
  operation: { type: "text", value: (row) => row.operation },
  workCenter: { type: "text", value: (row) => row.workCenter },
  quantity: { type: "number", value: (row) => row.quantity },
  unitOfMeasure: { type: "text", value: (row) => row.unitOfMeasureCode },
  amount: { type: "money", value: (row) => row.amount }
};

export async function productionDownload(
  request: Request,
  format: "csv" | "xlsx"
) {
  const { api, period, tab, query } = await resolveCloseReportRequest(
    request,
    "production"
  );
  const args = { ...period, ...query };
  switch (tab) {
    case "jobs":
      return reportDownload(request, format, {
        fileName: "production-by-job",
        sheetName: "Production by Job",
        period,
        rows: reportData(await api.accounting.getProductionReportJobs(args))
          .rows,
        columns: JOB_COLUMNS
      });
    case "items":
      return reportDownload(request, format, {
        fileName: "production-by-item",
        sheetName: "Production by Item",
        period,
        rows: reportData(await api.accounting.getProductionReportItems(args))
          .rows,
        columns: ITEM_COLUMNS
      });
    case "lines":
      return reportDownload(request, format, {
        fileName: "production-detail",
        sheetName: "Production Detail",
        period,
        rows: reportData(await api.accounting.getProductionReportLines(args))
          .rows,
        columns: LINE_COLUMNS
      });
    case "exceptions":
      return reportDownload(request, format, {
        fileName: "production-exceptions",
        sheetName: "Production Exceptions",
        period,
        rows: reportData(
          await api.accounting.getProductionReportExceptions(args)
        ).rows,
        columns: EXCEPTION_COLUMNS
      });
    default:
      throw new Response("This tab has no download", { status: 400 });
  }
}

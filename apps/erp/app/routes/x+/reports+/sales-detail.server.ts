// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import {
  queryReportRows,
  type SalesDetailCustomer,
  type SalesDetailRow
} from "~/modules/accounting/accounting.utils";
import { reportData, resolveCloseReportRequest } from "./close-report.server";
import {
  type ReportExportColumns,
  reportDownload
} from "./report-export.server";

type Query = Awaited<ReturnType<typeof resolveCloseReportRequest>>["query"];

const LINE_COLUMNS: ReportExportColumns<SalesDetailRow> = {
  type: { type: "text", value: (row) => row.type },
  documentNumber: { type: "text", value: (row) => row.documentNumber },
  customerId: { type: "text", value: (row) => row.customerName },
  customerReference: { type: "text", value: (row) => row.customerReference },
  salesOrderId: { type: "text", value: (row) => row.salesOrderNumber },
  returnOrder: { type: "text", value: (row) => row.salesReturnOrderNumber },
  invoiceDate: { type: "date", value: (row) => row.invoiceDate },
  postingDate: { type: "date", value: (row) => row.postingDate },
  shipDate: { type: "date", value: (row) => row.shipDate },
  shipmentNumber: { type: "text", value: (row) => row.shipments },
  lineType: { type: "text", value: (row) => row.lineType },
  itemId: { type: "text", value: (row) => row.itemReadableId },
  itemName: { type: "text", value: (row) => row.itemName },
  description: { type: "text", value: (row) => row.description },
  locationId: { type: "text", value: (row) => row.locationName },
  quantity: { type: "number", value: (row) => row.quantity },
  unitOfMeasure: { type: "text", value: (row) => row.unitOfMeasureCode },
  // A rate can have more decimals than an amount.
  unitPrice: { type: "number", value: (row) => row.unitPrice },
  discountPercent: { type: "percent", value: (row) => row.discountPercent },
  discountAmount: {
    type: "money",
    value: (row) => row.discountAmount,
    total: true
  },
  netSales: { type: "money", value: (row) => row.netSales, total: true },
  addOns: { type: "money", value: (row) => row.addOns, total: true },
  freight: { type: "money", value: (row) => row.freight, total: true },
  tax: { type: "money", value: (row) => row.tax, total: true },
  total: { type: "money", value: (row) => row.total, total: true },
  currencyCode: { type: "text", value: (row) => row.currencyCode },
  exchangeRate: { type: "number", value: (row) => row.exchangeRate },
  // Rows can be in several currencies, so this one is not added up.
  documentTotal: { type: "money", value: (row) => row.documentTotal }
};

const CUSTOMER_COLUMNS: ReportExportColumns<SalesDetailCustomer> = {
  customerName: { type: "text", value: (row) => row.customerName },
  documents: { type: "number", value: (row) => row.documents, total: true },
  discountAmount: {
    type: "money",
    value: (row) => row.discountAmount,
    total: true
  },
  netSales: { type: "money", value: (row) => row.netSales, total: true },
  addOns: { type: "money", value: (row) => row.addOns, total: true },
  freight: { type: "money", value: (row) => row.freight, total: true },
  tax: { type: "money", value: (row) => row.tax, total: true },
  total: { type: "money", value: (row) => row.total, total: true }
};

/** The By Customer rows in the order and under the search of the URL. */
export function querySalesDetailCustomers(
  customers: SalesDetailCustomer[],
  { search, sorts }: Query
) {
  return queryReportRows(customers, { search, sorts }, (row) => [
    row.customerName
  ]);
}

export async function salesDetailDownload(
  request: Request,
  format: "csv" | "xlsx"
) {
  const { api, period, tab, query } = await resolveCloseReportRequest(
    request,
    "sales-detail"
  );
  if (tab === "customers") {
    const { customers } = reportData(
      await api.accounting.getSalesDetailSummary(period)
    );
    return reportDownload(request, format, {
      fileName: "sales-detail-by-customer",
      sheetName: "Sales by Customer",
      period,
      rows: querySalesDetailCustomers(customers, query),
      columns: CUSTOMER_COLUMNS
    });
  }
  const { rows } = reportData(
    await api.accounting.getSalesDetail({ ...period, ...query })
  );
  return reportDownload(request, format, {
    fileName: "sales-detail",
    sheetName: "Sales Detail",
    period,
    rows,
    columns: LINE_COLUMNS
  });
}

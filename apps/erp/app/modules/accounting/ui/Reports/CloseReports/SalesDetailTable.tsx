// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { HStack } from "@carbon/react";
import { useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useMemo } from "react";
import {
  LuBox,
  LuCalendar,
  LuCircleDollarSign,
  LuCoins,
  LuFileText,
  LuHash,
  LuMapPin,
  LuPercent,
  LuReceipt,
  LuShoppingCart,
  LuTag,
  LuTruck,
  LuUser
} from "react-icons/lu";
import { DateTime, Hyperlink, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import Money from "~/components/Money";
import { exportOnlyColumn } from "~/components/Table/utils";
import {
  useBaseCurrency,
  usePercentFormatter,
  useQuantityFormatter
} from "~/hooks";
import {
  type SalesDetailAmount,
  type SalesDetailRow,
  type SalesDetailType,
  salesDetailTypes,
  type salesDetailOptions
} from "~/modules/accounting/accounting.utils";
import { path } from "~/utils/path";
import { salesDetailExport } from "./closeReportLinks";
import { useItemLink } from "./useItemLink";
import { type CloseReportViews, useReportViews } from "./useReportViews";

type SalesDetailTableProps = {
  data: SalesDetailRow[];
  count: number;
  nextCursor: string | null;
  options: ReturnType<typeof salesDetailOptions>;
  views: CloseReportViews;
};

const defaultColumnVisibility = { lineType: false, exchangeRate: false };
const defaultColumnPinning = { left: ["documentNumber"] };

const SalesDetailTable = memo(
  ({ data, count, nextCursor, options, views }: SalesDetailTableProps) => {
    const { t } = useLingui();
    const baseCurrency = useBaseCurrency();
    const formatQuantity = useQuantityFormatter();
    const percentFormatter = usePercentFormatter();
    const itemLink = useItemLink();
    const pageViews = useReportViews(views);

    const columns = useMemo<ColumnDef<SalesDetailRow>[]>(() => {
      const typeLabels: Record<SalesDetailType, string> = {
        Invoice: t`Invoice`,
        "Credit Memo": t`Credit Memo`,
        "Debit Memo": t`Debit Memo`,
        Void: t`Void`
      };
      const amount = (
        key: SalesDetailAmount,
        header: string
      ): ColumnDef<SalesDetailRow> => ({
        accessorKey: key,
        header,
        cell: ({ row }) => (
          <Money value={row.original[key]} currency={baseCurrency} />
        ),
        meta: { icon: <LuCircleDollarSign /> }
      });
      return [
        {
          accessorKey: "documentNumber",
          header: t`Document`,
          cell: ({ row }) => (
            <Hyperlink
              to={
                row.original.documentType === "Invoice"
                  ? path.to.salesInvoiceDetails(row.original.documentId)
                  : path.to.memo(row.original.documentId)
              }
            >
              {row.original.documentNumber}
            </Hyperlink>
          ),
          meta: { mobile: "P1", icon: <LuReceipt /> }
        },
        {
          accessorKey: "type",
          header: t`Type`,
          cell: ({ row }) => (
            <Enumerable value={typeLabels[row.original.type]} />
          ),
          meta: {
            icon: <LuTag />,
            filter: {
              type: "static",
              options: salesDetailTypes.map((type) => ({
                value: type,
                label: <Enumerable value={typeLabels[type]} />
              }))
            }
          }
        },
        {
          accessorKey: "postingDate",
          header: t`Posting Date`,
          cell: ({ row }) => (
            <DateTime value={row.original.postingDate} variant="date" />
          ),
          meta: { mobile: "P3", icon: <LuCalendar /> }
        },
        {
          accessorKey: "invoiceDate",
          header: t`Invoice Date`,
          cell: ({ row }) =>
            row.original.invoiceDate && (
              <DateTime value={row.original.invoiceDate} variant="date" />
            ),
          meta: { icon: <LuCalendar /> }
        },
        {
          accessorKey: "customerId",
          header: t`Customer`,
          cell: ({ row }) => (
            <Hyperlink to={path.to.customerDetails(row.original.customerId)}>
              {row.original.customerName}
            </Hyperlink>
          ),
          meta: {
            mobile: "P3",
            icon: <LuUser />,
            sortBy: "customerName",
            filter: { type: "static", options: options.customers }
          }
        },
        {
          accessorKey: "customerReference",
          header: t`Customer PO`,
          cell: ({ row }) => row.original.customerReference,
          meta: { icon: <LuHash /> }
        },
        {
          accessorKey: "salesOrderId",
          header: t`Sales Order`,
          cell: ({ row }) => {
            const {
              salesOrderId,
              salesOrderNumber,
              salesReturnOrderId,
              salesReturnOrderNumber
            } = row.original;
            if (salesOrderId) {
              return (
                <Hyperlink to={path.to.salesOrderDetails(salesOrderId)}>
                  {salesOrderNumber}
                </Hyperlink>
              );
            }
            return salesReturnOrderId ? (
              <Hyperlink to={path.to.salesReturnOrder(salesReturnOrderId)}>
                {salesReturnOrderNumber}
              </Hyperlink>
            ) : null;
          },
          meta: {
            icon: <LuShoppingCart />,
            sortBy: "salesOrderNumber",
            filter: { type: "static", options: options.salesOrders }
          }
        },
        {
          accessorKey: "shipDate",
          header: t`Ship Date`,
          cell: ({ row }) =>
            row.original.shipDate && (
              <DateTime value={row.original.shipDate} variant="date" />
            ),
          meta: { icon: <LuTruck />, filter: { type: "dateRange" } }
        },
        {
          accessorKey: "shipmentNumber",
          header: t`Shipment`,
          cell: ({ row }) => {
            const { shipmentId, shipmentNumber, shipmentCount } = row.original;
            return shipmentId ? (
              <HStack spacing={1}>
                <Hyperlink to={path.to.shipmentDetails(shipmentId)}>
                  {shipmentNumber}
                </Hyperlink>
                {shipmentCount > 1 && (
                  <span className="text-xs text-muted-foreground tabular-nums">
                    +{shipmentCount - 1}
                  </span>
                )}
              </HStack>
            ) : null;
          },
          meta: { icon: <LuTruck /> }
        },
        {
          accessorKey: "lineType",
          header: t`Line Type`,
          cell: ({ row }) => <Enumerable value={row.original.lineType} />,
          meta: { icon: <LuTag /> }
        },
        {
          accessorKey: "itemId",
          header: t`Item`,
          cell: ({ row }) =>
            row.original.itemReadableId && (
              <Hyperlink to={itemLink(row.original.itemId)}>
                {row.original.itemReadableId}
              </Hyperlink>
            ),
          meta: {
            icon: <LuBox />,
            sortBy: "itemReadableId",
            filter: { type: "static", options: options.items }
          }
        },
        {
          accessorKey: "description",
          header: t`Description`,
          cell: ({ row }) => (
            <span className="line-clamp-1 max-w-[280px]">
              {row.original.description ?? row.original.itemName}
            </span>
          ),
          meta: { icon: <LuFileText /> }
        },
        {
          accessorKey: "locationId",
          header: t`Location`,
          cell: ({ row }) => <Enumerable value={row.original.locationName} />,
          meta: {
            icon: <LuMapPin />,
            sortBy: "locationName",
            filter: { type: "static", options: options.locations }
          }
        },
        {
          accessorKey: "quantity",
          header: t`Quantity`,
          cell: ({ row }) =>
            row.original.quantity !== null && (
              <span className="tabular-nums">
                {formatQuantity(row.original.quantity)}{" "}
                <span className="text-muted-foreground">
                  {row.original.unitOfMeasureCode}
                </span>
              </span>
            ),
          meta: { icon: <LuHash /> }
        },
        {
          accessorKey: "unitPrice",
          header: t`Unit Price`,
          cell: ({ row }) =>
            row.original.unitPrice !== null && (
              <Money
                value={row.original.unitPrice}
                currency={baseCurrency}
                rate
              />
            ),
          meta: { icon: <LuCircleDollarSign /> }
        },
        {
          accessorKey: "discountPercent",
          header: t`Discount %`,
          cell: ({ row }) =>
            row.original.discountPercent !== null && (
              <span className="tabular-nums">
                {percentFormatter.format(row.original.discountPercent)}
              </span>
            ),
          meta: { icon: <LuPercent /> }
        },
        amount("discountAmount", t`Discount`),
        {
          ...amount("netSales", t`Net Sales`),
          meta: { mobile: "P2", icon: <LuCircleDollarSign /> }
        },
        amount("addOns", t`Add-Ons`),
        amount("freight", t`Freight`),
        amount("tax", t`Tax`),
        amount("total", t`Total`),
        {
          accessorKey: "currencyCode",
          header: t`Currency`,
          cell: ({ row }) => <Enumerable value={row.original.currencyCode} />,
          meta: {
            icon: <LuCoins />,
            filter: { type: "static", options: options.currencies }
          }
        },
        {
          accessorKey: "exchangeRate",
          header: t`Exchange Rate`,
          cell: ({ row }) => (
            <span className="tabular-nums">
              {formatQuantity(row.original.exchangeRate)}
            </span>
          ),
          meta: { icon: <LuCoins /> }
        },
        {
          accessorKey: "documentTotal",
          header: t`Document Total`,
          cell: ({ row }) => (
            <Money
              value={row.original.documentTotal}
              currency={row.original.currencyCode}
            />
          ),
          meta: { icon: <LuCircleDollarSign /> }
        },
        exportOnlyColumn<SalesDetailRow>({
          id: "itemName",
          header: t`Item Name`,
          value: (row) => row.itemName
        }),
        exportOnlyColumn<SalesDetailRow>({
          id: "unitOfMeasure",
          header: t`Unit of Measure`,
          value: (row) => row.unitOfMeasureCode
        }),
        exportOnlyColumn<SalesDetailRow>({
          id: "returnOrder",
          header: t`Return Order`,
          value: (row) => row.salesReturnOrderNumber
        })
      ];
    }, [t, baseCurrency, formatQuantity, percentFormatter, itemLink, options]);

    return (
      <Table<SalesDetailRow>
        compact
        data={data}
        columns={columns}
        count={count}
        infinite={{ dataKey: "rows", nextCursor, isCountExact: true }}
        defaultColumnVisibility={defaultColumnVisibility}
        defaultColumnPinning={defaultColumnPinning}
        title={pageViews.current?.name ?? t`Sales Detail`}
        pageViews={pageViews}
        serverExport={salesDetailExport}
        withCsvExport={false}
      />
    );
  }
);

SalesDetailTable.displayName = "SalesDetailTable";
export default SalesDetailTable;

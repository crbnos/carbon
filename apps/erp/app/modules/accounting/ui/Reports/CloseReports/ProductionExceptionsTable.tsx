// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useMemo } from "react";
import {
  LuBox,
  LuCalendar,
  LuCog,
  LuHardHat,
  LuHash,
  LuTriangleAlert,
  LuWrench
} from "react-icons/lu";
import { DateTime, Hyperlink, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import { exportOnlyColumn } from "~/components/Table/utils";
import { useQuantityFormatter } from "~/hooks";
import { path } from "~/utils/path";
import {
  type ProductionExceptionType,
  type ProductionReportException,
  productionExceptionTypes,
  type productionExceptionOptions
} from "../../../accounting.utils";
import { useItemLink } from "./useItemLink";
import { type CloseReportViews, useReportViews } from "./useReportViews";

type ProductionExceptionsTableProps = {
  data: ProductionReportException[];
  count: number;
  nextCursor: string | null;
  options: ReturnType<typeof productionExceptionOptions>;
  views: CloseReportViews;
};

const serverExport = {
  csv: path.to.productionReportCsv,
  xlsx: path.to.productionReportExcel
};

const ProductionExceptionsTable = memo(
  ({
    data,
    count,
    nextCursor,
    options,
    views
  }: ProductionExceptionsTableProps) => {
    const { t } = useLingui();
    const formatQuantity = useQuantityFormatter();
    const itemLink = useItemLink();
    const pageViews = useReportViews(views);

    const columns = useMemo<ColumnDef<ProductionReportException>[]>(() => {
      const typeLabels: Record<ProductionExceptionType, string> = {
        "Material Without Cost": t`Material Without Cost`,
        "Receipt Without Cost": t`Receipt Without Cost`,
        "Time Without Cost": t`Time Without Cost`,
        "Time Not Posted": t`Time Not Posted`,
        "Scrap Not Posted": t`Scrap Not Posted`
      };
      return [
        {
          accessorKey: "date",
          header: t`Date`,
          cell: ({ row }) => (
            <DateTime value={row.original.date} variant="date" />
          ),
          meta: { mobile: "P3", icon: <LuCalendar /> }
        },
        {
          accessorKey: "type",
          header: t`Exception`,
          cell: ({ row }) => (
            <Enumerable value={typeLabels[row.original.type]} />
          ),
          meta: {
            mobile: "P3",
            icon: <LuTriangleAlert />,
            filter: {
              type: "static",
              options: productionExceptionTypes.map((type) => ({
                value: type,
                label: <Enumerable value={typeLabels[type]} />
              }))
            }
          }
        },
        {
          accessorKey: "jobId",
          header: t`Job`,
          cell: ({ row }) => (
            <Hyperlink to={path.to.jobDetails(row.original.jobId)}>
              {row.original.jobNumber}
            </Hyperlink>
          ),
          meta: {
            mobile: "P1",
            icon: <LuHardHat />,
            sortBy: "jobNumber",
            filter: { type: "static", options: options.jobs }
          }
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
          accessorKey: "operation",
          header: t`Operation`,
          cell: ({ row }) => row.original.operation,
          meta: { icon: <LuCog /> }
        },
        {
          accessorKey: "workCenter",
          header: t`Work Center`,
          cell: ({ row }) => <Enumerable value={row.original.workCenter} />,
          meta: { icon: <LuWrench /> }
        },
        {
          accessorKey: "quantity",
          header: t`Quantity`,
          cell: ({ row }) => (
            <span className="tabular-nums">
              {formatQuantity(row.original.quantity)}{" "}
              <span className="text-muted-foreground">
                {row.original.unitOfMeasureCode}
              </span>
            </span>
          ),
          meta: { mobile: "P2", icon: <LuHash /> }
        },
        exportOnlyColumn<ProductionReportException>({
          id: "itemName",
          header: t`Item Name`,
          value: (row) => row.itemName
        }),
        exportOnlyColumn<ProductionReportException>({
          id: "unitOfMeasure",
          header: t`Unit of Measure`,
          value: (row) => row.unitOfMeasureCode
        })
      ];
    }, [t, formatQuantity, itemLink, options]);

    return (
      <Table<ProductionReportException>
        compact
        data={data}
        columns={columns}
        count={count}
        infinite={{ dataKey: "rows", nextCursor, isCountExact: true }}
        title={pageViews.current?.name ?? t`Production Exceptions`}
        pageViews={pageViews}
        serverExport={serverExport}
        withCsvExport={false}
      />
    );
  }
);

ProductionExceptionsTable.displayName = "ProductionExceptionsTable";
export default ProductionExceptionsTable;

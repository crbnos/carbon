// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useMemo } from "react";
import {
  LuBox,
  LuCalendar,
  LuCircleDollarSign,
  LuClock,
  LuGroup,
  LuHardHat,
  LuHash,
  LuMapPin,
  LuShoppingCart,
  LuStar,
  LuUser
} from "react-icons/lu";
import { DateTime, Hyperlink, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import Money from "~/components/Money";
import { exportOnlyColumn } from "~/components/Table/utils";
import { useBaseCurrency, usePermissions, useQuantityFormatter } from "~/hooks";
import { jobStatus } from "~/modules/production/production.models";
import JobStatus from "~/modules/production/ui/Jobs/JobStatus";
import { path } from "~/utils/path";
import {
  accountLedgerPermission,
  type ProductionReportJob,
  wipMovementColumns,
  wipMovements,
  type productionJobOptions
} from "../../../accounting.utils";
import AmountLink from "./AmountLink";
import type { CloseReportLink } from "./closeReportLinks";
import { productionExport } from "./closeReportLinks";
import { useItemLink } from "./useItemLink";
import { type CloseReportViews, useReportViews } from "./useReportViews";
import { useWipMovementLabels } from "./useWipMovementLabels";

type ProductionJobsTableProps = {
  data: ProductionReportJob[];
  count: number;
  nextCursor: string | null;
  options: ReturnType<typeof productionJobOptions>;
  linkTo: CloseReportLink<"production">;
  views: CloseReportViews;
};

const defaultColumnPinning = { left: ["jobId"] };

const ProductionJobsTable = memo(
  ({
    data,
    count,
    nextCursor,
    options,
    linkTo,
    views
  }: ProductionJobsTableProps) => {
    const { t } = useLingui();
    const baseCurrency = useBaseCurrency();
    const formatQuantity = useQuantityFormatter();
    const movementLabels = useWipMovementLabels();
    const itemLink = useItemLink();
    const pageViews = useReportViews(views);
    // A movement opens the Lines tab: journal lines, Journal Entries View only.
    const canReadLines = usePermissions().has(accountLedgerPermission);

    const columns = useMemo<ColumnDef<ProductionReportJob>[]>(() => {
      const balance = (
        key: "openingWip" | "closingWip",
        header: string
      ): ColumnDef<ProductionReportJob> => ({
        accessorKey: key,
        header,
        cell: ({ row }) => (
          <Money
            value={row.original[key]}
            currency={baseCurrency}
            className="font-medium"
          />
        ),
        meta: {
          icon: <LuCircleDollarSign />,
          mobile: key === "closingWip" ? "P2" : undefined
        }
      });
      const quantity = (
        key: "quantityReceived" | "quantityScrapped",
        header: string
      ): ColumnDef<ProductionReportJob> => ({
        accessorKey: key,
        header,
        cell: ({ row }) => (
          <span className="tabular-nums">
            {formatQuantity(row.original[key])}
          </span>
        ),
        meta: { icon: <LuHash /> }
      });
      return [
        {
          accessorKey: "jobId",
          header: t`Job`,
          cell: ({ row }) =>
            row.original.jobId ? (
              <Hyperlink to={path.to.jobDetails(row.original.jobId)}>
                {row.original.jobNumber}
              </Hyperlink>
            ) : (
              <span className="text-muted-foreground">{t`Not on a Job`}</span>
            ),
          meta: {
            mobile: "P1",
            icon: <LuHardHat />,
            sortBy: "jobNumber",
            filter: { type: "static", options: options.jobs }
          }
        },
        {
          accessorKey: "status",
          header: t`Status`,
          cell: ({ row }) => <JobStatus status={row.original.status} />,
          meta: {
            mobile: "P3",
            icon: <LuStar />,
            filter: {
              type: "static",
              options: jobStatus.map((status) => ({
                value: status,
                label: <JobStatus status={status} />
              }))
            }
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
            mobile: "P3",
            icon: <LuBox />,
            sortBy: "itemReadableId",
            filter: { type: "static", options: options.items }
          }
        },
        {
          accessorKey: "itemPostingGroupId",
          header: t`Item Group`,
          cell: ({ row }) => (
            <Enumerable value={row.original.itemPostingGroupName} />
          ),
          meta: {
            icon: <LuGroup />,
            sortBy: "itemPostingGroupName",
            filter: { type: "static", options: options.itemPostingGroups }
          }
        },
        {
          accessorKey: "customerId",
          header: t`Customer`,
          cell: ({ row }) =>
            row.original.customerId && (
              <Hyperlink to={path.to.customerDetails(row.original.customerId)}>
                {row.original.customerName}
              </Hyperlink>
            ),
          meta: {
            icon: <LuUser />,
            sortBy: "customerName",
            filter: { type: "static", options: options.customers }
          }
        },
        {
          accessorKey: "salesOrderNumber",
          header: t`Sales Order`,
          cell: ({ row }) =>
            row.original.salesOrderId && (
              <Hyperlink
                to={path.to.salesOrderDetails(row.original.salesOrderId)}
              >
                {row.original.salesOrderNumber}
              </Hyperlink>
            ),
          meta: { icon: <LuShoppingCart /> }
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
        quantity("quantityReceived", t`Received`),
        quantity("quantityScrapped", t`Scrapped Quantity`),
        balance("openingWip", t`Opening WIP`),
        ...wipMovements.map((movement): ColumnDef<ProductionReportJob> => {
          const key = wipMovementColumns[movement];
          return {
            accessorKey: key,
            header: movementLabels[movement],
            cell: ({ row }) => {
              const value = row.original[key];
              if (value === 0) {
                return <span className="text-muted-foreground">—</span>;
              }
              if (!canReadLines) {
                return <Money value={value} currency={baseCurrency} />;
              }
              return (
                <AmountLink
                  value={value}
                  currency={baseCurrency}
                  to={linkTo({
                    tab: "lines",
                    filters: [
                      `movement:eq:${movement}`,
                      ...(row.original.jobId
                        ? [`jobId:eq:${row.original.jobId}`]
                        : [])
                    ]
                  })}
                />
              );
            },
            meta: { icon: <LuCircleDollarSign /> }
          };
        }),
        balance("closingWip", t`Closing WIP`),
        {
          accessorKey: "completedDate",
          header: t`Completed`,
          cell: ({ row }) =>
            row.original.completedDate && (
              <DateTime value={row.original.completedDate} variant="date" />
            ),
          meta: { icon: <LuCalendar /> }
        },
        {
          accessorKey: "lastActivityDate",
          header: t`Last Activity`,
          cell: ({ row }) =>
            row.original.lastActivityDate && (
              <DateTime value={row.original.lastActivityDate} variant="date" />
            ),
          meta: { icon: <LuCalendar /> }
        },
        {
          accessorKey: "daysSinceLastActivity",
          header: t`Days Since Last Activity`,
          cell: ({ row }) => (
            <span className="tabular-nums">
              {row.original.daysSinceLastActivity}
            </span>
          ),
          meta: { icon: <LuClock /> }
        },
        exportOnlyColumn<ProductionReportJob>({
          id: "itemName",
          header: t`Item Name`,
          value: (row) => row.itemName
        }),
        exportOnlyColumn<ProductionReportJob>({
          id: "unitOfMeasure",
          header: t`Unit of Measure`,
          value: (row) => row.unitOfMeasureCode
        })
      ];
    }, [
      t,
      baseCurrency,
      formatQuantity,
      movementLabels,
      itemLink,
      options,
      linkTo,
      canReadLines
    ]);

    return (
      <Table<ProductionReportJob>
        compact
        data={data}
        columns={columns}
        count={count}
        infinite={{ dataKey: "rows", nextCursor, isCountExact: true }}
        defaultColumnPinning={defaultColumnPinning}
        title={pageViews.current?.name ?? t`Production by Job`}
        pageViews={pageViews}
        serverExport={productionExport}
        withCsvExport={false}
      />
    );
  }
);

ProductionJobsTable.displayName = "ProductionJobsTable";
export default ProductionJobsTable;

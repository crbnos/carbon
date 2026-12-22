// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { Permissions } from "@carbon/database/access";
import { useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useMemo } from "react";
import {
  LuArrowLeftRight,
  LuBookOpen,
  LuBox,
  LuCalendar,
  LuCircleDollarSign,
  LuCog,
  LuFileText,
  LuGroup,
  LuHardHat,
  LuHash,
  LuMapPin,
  LuStar,
  LuUser
} from "react-icons/lu";
import { DateTime, Hyperlink, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import Money from "~/components/Money";
import { exportOnlyColumn } from "~/components/Table/utils";
import { useBaseCurrency, usePermissions, useQuantityFormatter } from "~/hooks";
import {
  type ProductionReportLine,
  wipMovements,
  type productionLineOptions
} from "~/modules/accounting/accounting.utils";
import { jobStatus } from "~/modules/production/production.models";
import JobStatus from "~/modules/production/ui/Jobs/JobStatus";
import { path } from "~/utils/path";
import { productionExport } from "./closeReportLinks";
import { useItemLink } from "./useItemLink";
import { type CloseReportViews, useReportViews } from "./useReportViews";
import { useWipMovementLabels } from "./useWipMovementLabels";

type ProductionLinesTableProps = {
  data: ProductionReportLine[];
  count: number;
  nextCursor: string | null;
  options: ReturnType<typeof productionLineOptions>;
  views: CloseReportViews;
};

const defaultColumnVisibility = {
  jobStatus: false,
  itemPostingGroupId: false,
  customerId: false
};

const ProductionLinesTable = memo(
  ({ data, count, nextCursor, options, views }: ProductionLinesTableProps) => {
    const { t } = useLingui();
    const baseCurrency = useBaseCurrency();
    const formatQuantity = useQuantityFormatter();
    const movementLabels = useWipMovementLabels();
    const itemLink = useItemLink();
    const pageViews = useReportViews(views);
    const canViewEmployees = usePermissions().has(
      Permissions.People.Employees.View
    );

    const columns = useMemo<ColumnDef<ProductionReportLine>[]>(
      () => [
        {
          accessorKey: "postingDate",
          header: t`Posting Date`,
          cell: ({ row }) => (
            <DateTime value={row.original.postingDate} variant="date" />
          ),
          meta: { mobile: "P3", icon: <LuCalendar /> }
        },
        {
          accessorKey: "workDate",
          header: t`Work Date`,
          cell: ({ row }) =>
            row.original.workDate && (
              <DateTime value={row.original.workDate} variant="date" />
            ),
          meta: { icon: <LuCalendar /> }
        },
        {
          accessorKey: "journalNumber",
          header: t`Journal Entry`,
          cell: ({ row }) => (
            <Hyperlink to={path.to.journalEntryDetails(row.original.journalId)}>
              {row.original.journalNumber}
            </Hyperlink>
          ),
          meta: { mobile: "P1", icon: <LuBookOpen /> }
        },
        {
          accessorKey: "movement",
          header: t`Movement`,
          cell: ({ row }) => (
            <Enumerable value={movementLabels[row.original.movement]} />
          ),
          meta: {
            mobile: "P2",
            icon: <LuArrowLeftRight />,
            filter: {
              type: "static",
              options: wipMovements.map((movement) => ({
                value: movement,
                label: <Enumerable value={movementLabels[movement]} />
              }))
            }
          }
        },
        {
          accessorKey: "jobId",
          header: t`Job`,
          cell: ({ row }) =>
            row.original.jobId && (
              <Hyperlink to={path.to.jobDetails(row.original.jobId)}>
                {row.original.jobNumber}
              </Hyperlink>
            ),
          meta: {
            icon: <LuHardHat />,
            sortBy: "jobNumber",
            filter: { type: "static", options: options.jobs }
          }
        },
        {
          accessorKey: "jobStatus",
          header: t`Job Status`,
          cell: ({ row }) => <JobStatus status={row.original.jobStatus} />,
          meta: {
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
          accessorKey: "jobItemId",
          header: t`Job Item`,
          cell: ({ row }) =>
            row.original.jobItemReadableId && (
              <Hyperlink to={itemLink(row.original.jobItemId)}>
                {row.original.jobItemReadableId}
              </Hyperlink>
            ),
          meta: {
            icon: <LuBox />,
            sortBy: "jobItemReadableId",
            filter: { type: "static", options: options.jobItems }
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
          accessorKey: "operation",
          header: t`Operation`,
          cell: ({ row }) => row.original.operation,
          meta: { icon: <LuCog /> }
        },
        ...(canViewEmployees
          ? [
              {
                accessorKey: "employeeId",
                header: t`Employee`,
                cell: ({ row }) => row.original.employeeName,
                meta: {
                  icon: <LuUser />,
                  sortBy: "employeeName",
                  filter: { type: "static", options: options.employees }
                }
              } satisfies ColumnDef<ProductionReportLine>
            ]
          : []),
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
          accessorKey: "description",
          header: t`Description`,
          cell: ({ row }) => (
            <span className="line-clamp-1 max-w-[280px]">
              {row.original.description}
            </span>
          ),
          enableSorting: false,
          meta: { icon: <LuFileText /> }
        },
        {
          accessorKey: "quantity",
          header: t`Quantity`,
          cell: ({ row }) =>
            row.original.quantity !== null && (
              <span className="tabular-nums">
                {formatQuantity(row.original.quantity)}
              </span>
            ),
          meta: { icon: <LuHash /> }
        },
        {
          accessorKey: "amount",
          header: t`Amount`,
          cell: ({ row }) => (
            <Money value={row.original.amount} currency={baseCurrency} />
          ),
          meta: { mobile: "P2", icon: <LuCircleDollarSign /> }
        },
        exportOnlyColumn<ProductionReportLine>({
          id: "itemName",
          header: t`Item Name`,
          value: (row) => row.itemName
        })
      ],
      [
        t,
        baseCurrency,
        formatQuantity,
        movementLabels,
        itemLink,
        options,
        canViewEmployees
      ]
    );

    return (
      <Table<ProductionReportLine>
        compact
        data={data}
        columns={columns}
        count={count}
        infinite={{ dataKey: "rows", nextCursor, isCountExact: true }}
        defaultColumnVisibility={defaultColumnVisibility}
        title={pageViews.current?.name ?? t`Production Lines`}
        pageViews={pageViews}
        serverExport={productionExport}
        withCsvExport={false}
      />
    );
  }
);

ProductionLinesTable.displayName = "ProductionLinesTable";
export default ProductionLinesTable;

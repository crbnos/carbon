// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useMemo } from "react";
import {
  LuBox,
  LuCircleDollarSign,
  LuGroup,
  LuHash,
  LuSheet
} from "react-icons/lu";
import { Hyperlink, Table } from "~/components";
import { Enumerable } from "~/components/Enumerable";
import Money from "~/components/Money";
import { exportOnlyColumn } from "~/components/Table/utils";
import { useBaseCurrency, useQuantityFormatter } from "~/hooks";
import { path } from "~/utils/path";
import type {
  ProductionReportItem,
  productionItemOptions
} from "../../../accounting.utils";
import { useItemLink } from "./useItemLink";
import { type CloseReportViews, useReportViews } from "./useReportViews";

type ProductionItemsTableProps = {
  data: ProductionReportItem[];
  count: number;
  nextCursor: string | null;
  options: ReturnType<typeof productionItemOptions>;
  views: CloseReportViews;
};

const serverExport = {
  csv: path.to.productionReportCsv,
  xlsx: path.to.productionReportExcel
};

const ProductionItemsTable = memo(
  ({ data, count, nextCursor, options, views }: ProductionItemsTableProps) => {
    const { t } = useLingui();
    const baseCurrency = useBaseCurrency();
    const formatQuantity = useQuantityFormatter();
    const itemLink = useItemLink();
    const pageViews = useReportViews(views);

    const columns = useMemo<ColumnDef<ProductionReportItem>[]>(() => {
      const quantity = (
        key: "quantityConsumed" | "quantityProduced",
        header: string
      ): ColumnDef<ProductionReportItem> => ({
        accessorKey: key,
        header,
        cell: ({ row }) => (
          <span className="tabular-nums">
            {formatQuantity(row.original[key])}{" "}
            <span className="text-muted-foreground">
              {row.original.unitOfMeasureCode}
            </span>
          </span>
        ),
        meta: { icon: <LuHash /> }
      });
      const cost = (
        key: "costConsumed" | "costProduced",
        header: string
      ): ColumnDef<ProductionReportItem> => ({
        accessorKey: key,
        header,
        cell: ({ row }) => (
          <Money value={row.original[key]} currency={baseCurrency} />
        ),
        meta: {
          icon: <LuCircleDollarSign />,
          mobile: key === "costProduced" ? "P2" : "P3"
        }
      });
      return [
        {
          accessorKey: "itemId",
          header: t`Item`,
          cell: ({ row }) => (
            <div className="flex flex-col">
              <Hyperlink to={itemLink(row.original.itemId)}>
                {row.original.itemReadableId}
              </Hyperlink>
              <span className="line-clamp-1 text-xs text-muted-foreground">
                {row.original.itemName}
              </span>
            </div>
          ),
          meta: {
            mobile: "P1",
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
          accessorKey: "accountId",
          header: t`Account`,
          cell: ({ row }) =>
            row.original.accountId && (
              <span>
                <span className="tabular-nums text-muted-foreground">
                  {row.original.accountNumber}
                </span>{" "}
                {row.original.accountName}
              </span>
            ),
          meta: {
            icon: <LuSheet />,
            sortBy: "accountNumber",
            filter: { type: "static", options: options.accounts }
          }
        },
        quantity("quantityConsumed", t`Quantity Consumed`),
        cost("costConsumed", t`Cost Consumed`),
        quantity("quantityProduced", t`Quantity Produced`),
        cost("costProduced", t`Cost Produced`),
        exportOnlyColumn<ProductionReportItem>({
          id: "itemName",
          header: t`Item Name`,
          value: (row) => row.itemName
        }),
        exportOnlyColumn<ProductionReportItem>({
          id: "accountName",
          header: t`Account Name`,
          value: (row) => row.accountName
        }),
        exportOnlyColumn<ProductionReportItem>({
          id: "unitOfMeasure",
          header: t`Unit of Measure`,
          value: (row) => row.unitOfMeasureCode
        })
      ];
    }, [t, baseCurrency, formatQuantity, itemLink, options]);

    return (
      <Table<ProductionReportItem>
        compact
        data={data}
        columns={columns}
        count={count}
        infinite={{ dataKey: "rows", nextCursor, isCountExact: true }}
        title={pageViews.current?.name ?? t`Production by Item`}
        pageViews={pageViews}
        serverExport={serverExport}
        withCsvExport={false}
      />
    );
  }
);

ProductionItemsTable.displayName = "ProductionItemsTable";
export default ProductionItemsTable;

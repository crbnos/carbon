// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useLingui } from "@lingui/react/macro";
import type { ColumnDef } from "@tanstack/react-table";
import { memo, useMemo } from "react";
import { LuCircleDollarSign, LuFileText, LuUser } from "react-icons/lu";
import { Hyperlink, Table } from "~/components";
import { useBaseCurrency } from "~/hooks";
import { path } from "~/utils/path";
import type {
  SalesDetailAmount,
  SalesDetailCustomer
} from "../../../accounting.utils";
import AmountLink from "./AmountLink";
import type { CloseReportLink } from "./closeReportLinks";
import { type CloseReportViews, useReportViews } from "./useReportViews";

type SalesDetailCustomersTableProps = {
  data: SalesDetailCustomer[];
  linkTo: CloseReportLink<"sales-detail">;
  views: CloseReportViews;
};

const serverExport = {
  csv: path.to.salesDetailReportCsv,
  xlsx: path.to.salesDetailReportExcel
};

const SalesDetailCustomersTable = memo(
  ({ data, linkTo, views }: SalesDetailCustomersTableProps) => {
    const { t } = useLingui();
    const baseCurrency = useBaseCurrency();
    const pageViews = useReportViews(views);

    const columns = useMemo<ColumnDef<SalesDetailCustomer>[]>(() => {
      const amount = (
        key: SalesDetailAmount,
        header: string,
        mobile?: "P2"
      ): ColumnDef<SalesDetailCustomer> => ({
        accessorKey: key,
        header,
        cell: ({ row }) => (
          <AmountLink
            value={row.original[key]}
            currency={baseCurrency}
            to={linkTo({
              filters: [`customerId:eq:${row.original.customerId}`]
            })}
          />
        ),
        meta: { icon: <LuCircleDollarSign />, mobile }
      });
      return [
        {
          accessorKey: "customerName",
          header: t`Customer`,
          cell: ({ row }) => (
            <Hyperlink to={path.to.customerDetails(row.original.customerId)}>
              {row.original.customerName}
            </Hyperlink>
          ),
          meta: { mobile: "P1", icon: <LuUser /> }
        },
        {
          accessorKey: "documents",
          header: t`Documents`,
          cell: ({ row }) => (
            <span className="tabular-nums">{row.original.documents}</span>
          ),
          meta: { mobile: "P3", icon: <LuFileText /> }
        },
        amount("discountAmount", t`Discount`),
        amount("netSales", t`Net Sales`, "P2"),
        amount("addOns", t`Add-Ons`),
        amount("freight", t`Freight`),
        amount("tax", t`Tax`),
        amount("total", t`Total`)
      ];
    }, [t, baseCurrency, linkTo]);

    return (
      <Table<SalesDetailCustomer>
        compact
        data={data}
        columns={columns}
        count={data.length}
        getRowId={(row) => row.customerId}
        title={pageViews.current?.name ?? t`Sales by Customer`}
        pageViews={pageViews}
        serverExport={serverExport}
        withCsvExport={false}
      />
    );
  }
);

SalesDetailCustomersTable.displayName = "SalesDetailCustomersTable";
export default SalesDetailCustomersTable;

// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getLogger } from "@carbon/logger";
import { VStack } from "@carbon/react";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type {
  ActionFunctionArgs,
  LoaderFunctionArgs,
  MetaFunction
} from "react-router";
import { useLoaderData } from "react-router";
import { closeReportViewValidator } from "~/modules/accounting/accounting.models";
import {
  salesDetailTies,
  salesDetailTotals
} from "~/modules/accounting/accounting.utils";
import CloseReportBar, {
  TieOutStatus
} from "~/modules/accounting/ui/Reports/CloseReports/CloseReportBar";
import { useCloseReportLink } from "~/modules/accounting/ui/Reports/CloseReports/closeReportLinks";
import ReportTotals from "~/modules/accounting/ui/Reports/CloseReports/ReportTotals";
import SalesDetailCustomersTable from "~/modules/accounting/ui/Reports/CloseReports/SalesDetailCustomersTable";
import SalesDetailTable from "~/modules/accounting/ui/Reports/CloseReports/SalesDetailTable";
import SalesDetailTieOutPanel from "~/modules/accounting/ui/Reports/CloseReports/SalesDetailTieOutPanel";
import type { Handle } from "~/utils/handle";
import { listErrorPage } from "~/utils/list-registry/list-error";
import { PAGE_SIZE } from "~/utils/pagination";
import { path } from "~/utils/path";
import { revalidateOnSearchChange } from "~/utils/revalidate";
import {
  closeReportFrame,
  nextPageToken,
  reportData,
  resolveCloseReportRequest
} from "./close-report.server";
import { reportViewAction } from "./report-views.server";
import { querySalesDetailCustomers } from "./sales-detail.server";

const logger = getLogger("erp", "reports-sales-detail");

export const meta: MetaFunction = () => [{ title: "Carbon | Sales Detail" }];

export const handle: Handle = {
  breadcrumb: msg`Sales Detail`,
  to: path.to.salesDetailReport
};

export const shouldRevalidate = revalidateOnSearchChange;

export async function loader({ request }: LoaderFunctionArgs) {
  const report = await resolveCloseReportRequest(request, "sales-detail");
  const { api, companyId, tab, period, query, offset } = report;
  // By Customer adds up the whole period: its search and order are its own.
  const args = tab === "customers" ? period : { ...period, ...query };

  if (offset > 0) {
    const later = await api.accounting.getSalesDetail({
      ...args,
      limit: PAGE_SIZE,
      offset
    });
    if (later.error) {
      logger.error("Failed to load a later page of Sales Detail", {
        companyId,
        error: later.error
      });
      return listErrorPage("rows");
    }
    const { rows, count } = later.data;
    // Only the table reads a later page, and it takes the rows and the token.
    return { rows, nextCursor: nextPageToken(offset, count) } as never;
  }

  const [data, frame] = await Promise.all([
    api.accounting.getSalesDetailReport({ ...args, limit: PAGE_SIZE }),
    closeReportFrame(report, "sales-detail")
  ]);
  const { rows, count, options, tieOut, ...found } = reportData(data);
  const customers =
    tab === "customers"
      ? querySalesDetailCustomers(found.customers, query)
      : [];

  return {
    ...frame,
    tab,
    period,
    rows: tab === "lines" ? rows : [],
    count,
    nextCursor: nextPageToken(0, count),
    totals: tab === "customers" ? salesDetailTotals(customers) : found.totals,
    options,
    customers,
    tieOut
  };
}

export async function action({ request }: ActionFunctionArgs) {
  return reportViewAction(request, closeReportViewValidator);
}

export default function SalesDetailRoute() {
  const {
    tab,
    period,
    rows,
    count,
    nextCursor,
    totals,
    options,
    customers,
    tieOut,
    fiscalStartMonth,
    savedViews,
    activeViewId,
    currentUserId
  } = useLoaderData<typeof loader>();
  const { t } = useLingui();
  const linkTo = useCloseReportLink("sales-detail");
  const views = {
    reportKey: "sales-detail",
    tab,
    savedViews,
    activeViewId,
    currentUserId
  } as const;

  return (
    <VStack spacing={0} className="h-full">
      {tab === "tie-out" && (
        <h1 className="sr-only">
          <Trans>Sales Detail</Trans>
        </h1>
      )}
      <CloseReportBar<"sales-detail">
        tabs={[
          { key: "lines", name: t`Lines` },
          { key: "customers", name: t`By Customer` },
          { key: "tie-out", name: t`Tie-Out` }
        ]}
        tab={tab}
        linkTo={linkTo}
        fiscalStartMonth={fiscalStartMonth}
      >
        <TieOutStatus
          ties={
            tieOut === null || tieOut === "unavailable"
              ? tieOut
              : salesDetailTies(tieOut)
          }
          to={linkTo({ tab: "tie-out" })}
        />
      </CloseReportBar>
      {tab !== "tie-out" && (
        <ReportTotals
          totals={[
            { label: t`Net Sales`, value: totals.netSales },
            { label: t`Add-Ons`, value: totals.addOns },
            { label: t`Freight`, value: totals.freight },
            { label: t`Tax`, value: totals.tax },
            { label: t`Total`, value: totals.total },
            { label: t`Discount`, value: totals.discountAmount }
          ]}
        />
      )}
      {tab === "lines" && (
        <SalesDetailTable
          data={rows}
          count={count}
          nextCursor={nextCursor}
          options={options}
          views={views}
        />
      )}
      {tab === "customers" && (
        <SalesDetailCustomersTable
          data={customers}
          linkTo={linkTo}
          views={views}
        />
      )}
      {tab === "tie-out" && (
        <SalesDetailTieOutPanel tieOut={tieOut} startDate={period.startDate} />
      )}
    </VStack>
  );
}

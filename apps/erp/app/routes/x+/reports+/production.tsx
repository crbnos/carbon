// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { holdsGate } from "@carbon/database/access";
import { getLogger } from "@carbon/logger";
import { VStack } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import type {
  ActionFunctionArgs,
  LoaderFunctionArgs,
  MetaFunction
} from "react-router";
import { useLoaderData } from "react-router";
import { DateTime } from "~/components";
import { usePermissions, useSettings } from "~/hooks";
import { closeReportViewValidator } from "~/modules/accounting/accounting.models";
import {
  accountLedgerPermission,
  productionTies,
  wipMovements
} from "~/modules/accounting/accounting.utils";
import CloseReportBar, {
  TieOutStatus
} from "~/modules/accounting/ui/Reports/CloseReports/CloseReportBar";
import {
  closeReportPath,
  useCloseReportLink
} from "~/modules/accounting/ui/Reports/CloseReports/closeReportLinks";
import ProductionExceptionsTable from "~/modules/accounting/ui/Reports/CloseReports/ProductionExceptionsTable";
import ProductionItemsTable from "~/modules/accounting/ui/Reports/CloseReports/ProductionItemsTable";
import ProductionJobsTable from "~/modules/accounting/ui/Reports/CloseReports/ProductionJobsTable";
import ProductionLinesTable from "~/modules/accounting/ui/Reports/CloseReports/ProductionLinesTable";
import ProductionSummary from "~/modules/accounting/ui/Reports/CloseReports/ProductionSummary";
import ProductionTieOutPanel from "~/modules/accounting/ui/Reports/CloseReports/ProductionTieOutPanel";
import ReportNotice from "~/modules/accounting/ui/Reports/CloseReports/ReportNotice";
import ReportTotals from "~/modules/accounting/ui/Reports/CloseReports/ReportTotals";
import { useWipMovementLabels } from "~/modules/accounting/ui/Reports/CloseReports/useWipMovementLabels";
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

const logger = getLogger("erp", "reports-production");

export const meta: MetaFunction = () => [{ title: "Carbon | Production" }];

export const handle: Handle = {
  breadcrumb: msg`Production`,
  to: path.to.productionReport
};

export const shouldRevalidate = revalidateOnSearchChange;

export async function loader({ request }: LoaderFunctionArgs) {
  const report = await resolveCloseReportRequest(request, "production");
  const { api, companyId, permissions, tab, period, query, offset } = report;

  // The Lines tab lists journal lines. A link or saved view to it opens the
  // Summary for a person without Journal Entries: a refusal would replace the page.
  if (
    tab === "lines" &&
    !holdsGate(permissions, accountLedgerPermission, companyId)
  ) {
    throw redirect(
      closeReportPath("production", {}, new URL(request.url).searchParams)
    );
  }

  if (tab === "summary" || tab === "tie-out") {
    const [data, frame] = await Promise.all([
      api.accounting.getProductionReport(period),
      closeReportFrame(report, "production")
    ]);
    const { opening, movements, closing, tieOut } = reportData(data);
    return {
      ...frame,
      period,
      report: { tab, opening, movements, closing, tieOut }
    };
  }

  const args = { ...period, ...query, tab, limit: PAGE_SIZE, offset };
  if (offset > 0) {
    const later = await api.accounting.getProductionReportTab(args);
    if (later.error) {
      logger.error("Failed to load a later page of Production", {
        companyId,
        tab,
        error: later.error
      });
      return listErrorPage("rows");
    }
    const { rows, count } = later.data;
    // Only the table reads a later page, and it takes the rows and the token.
    return { rows, nextCursor: nextPageToken(offset, count) } as never;
  }

  const [data, frame] = await Promise.all([
    api.accounting.getProductionReportTab(args),
    closeReportFrame(report, "production")
  ]);
  const list = reportData(data);
  return {
    ...frame,
    period,
    report: { ...list, nextCursor: nextPageToken(0, list.count) }
  };
}

export async function action({ request }: ActionFunctionArgs) {
  return reportViewAction(request, "production", closeReportViewValidator);
}

export default function ProductionReportRoute() {
  const {
    report,
    period,
    fiscalStartMonth,
    savedViews,
    activeViewId,
    currentUserId
  } = useLoaderData<typeof loader>();
  const { t } = useLingui();
  const linkTo = useCloseReportLink("production");
  const movementLabels = useWipMovementLabels();
  const { accountingCutoverDate } = useSettings();
  // The Lines tab lists journal lines: offered only with Journal Entries View.
  const canReadLines = usePermissions().has(accountLedgerPermission);
  const views = {
    reportKey: "production",
    tab: report.tab,
    savedViews,
    activeViewId,
    currentUserId
  } as const;
  const startsLate =
    !!accountingCutoverDate && period.startDate < accountingCutoverDate;

  return (
    <VStack spacing={0} className="h-full">
      <h1 className="sr-only">
        <Trans>Production</Trans>
      </h1>
      <CloseReportBar<"production">
        tabs={[
          { key: "summary", name: t`Summary` },
          { key: "jobs", name: t`By Job` },
          { key: "items", name: t`By Item` },
          ...(canReadLines ? [{ key: "lines" as const, name: t`Lines` }] : []),
          { key: "exceptions", name: t`Exceptions` },
          { key: "tie-out", name: t`Tie-Out` }
        ]}
        tab={report.tab}
        linkTo={linkTo}
        fiscalStartMonth={fiscalStartMonth}
      >
        {(report.tab === "summary" || report.tab === "tie-out") && (
          <TieOutStatus
            ties={
              report.tieOut === null || report.tieOut === "unavailable"
                ? report.tieOut
                : productionTies(report.tieOut)
            }
            to={linkTo({ tab: "tie-out" })}
          />
        )}
      </CloseReportBar>
      {(!accountingCutoverDate || startsLate) && (
        <div className="w-full px-4 pt-4">
          <ReportNotice variant="info">
            {accountingCutoverDate ? (
              <Trans>
                Job cost starts on{" "}
                <DateTime value={accountingCutoverDate} variant="date" />
              </Trans>
            ) : (
              <Trans>Job cost starts when accounting is set up</Trans>
            )}
          </ReportNotice>
        </div>
      )}
      {report.tab === "summary" && (
        <ProductionSummary {...report} linkTo={linkTo} />
      )}
      {report.tab === "tie-out" && (
        <ProductionTieOutPanel
          tieOut={report.tieOut}
          period={
            startsLate
              ? { ...period, startDate: accountingCutoverDate }
              : period
          }
          linkTo={linkTo}
        />
      )}
      {report.tab === "jobs" && (
        <>
          <ReportTotals
            totals={[
              { label: t`Opening WIP`, value: report.totals.opening },
              ...wipMovements
                .filter((movement) => report.totals.movements[movement] !== 0)
                .map((movement) => ({
                  label: movementLabels[movement],
                  value: report.totals.movements[movement]
                })),
              { label: t`Closing WIP`, value: report.totals.closing }
            ]}
          />
          <ProductionJobsTable
            data={report.rows}
            count={report.count}
            nextCursor={report.nextCursor}
            options={report.options}
            linkTo={linkTo}
            views={views}
          />
        </>
      )}
      {report.tab === "items" && (
        <>
          <ReportTotals
            totals={[
              { label: t`Cost Consumed`, value: report.totals.costConsumed },
              { label: t`Cost Produced`, value: report.totals.costProduced }
            ]}
          />
          <ProductionItemsTable
            data={report.rows}
            count={report.count}
            nextCursor={report.nextCursor}
            options={report.options}
            views={views}
          />
        </>
      )}
      {report.tab === "lines" && (
        <>
          <ReportTotals
            totals={[{ label: t`Amount`, value: report.totals.amount }]}
          />
          <ProductionLinesTable
            data={report.rows}
            count={report.count}
            nextCursor={report.nextCursor}
            options={report.options}
            views={views}
          />
        </>
      )}
      {report.tab === "exceptions" && (
        <ProductionExceptionsTable
          data={report.rows}
          count={report.count}
          nextCursor={report.nextCursor}
          options={report.options}
          views={views}
        />
      )}
    </VStack>
  );
}

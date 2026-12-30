// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { RecordOutlet, VStack } from "@carbon/react";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import { Trans, useLingui } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import { useMemo, useState } from "react";
import { type LoaderFunctionArgs, useLoaderData } from "react-router";
import { financialReportParamsValidator } from "~/modules/accounting/accounting.models";
import { reportCurrencies } from "~/modules/accounting/accounting.utils";
import {
  type CashFlowLabels,
  CashFlowStatementTree,
  exportCashFlowStatement,
  getPeriodColumnLabel,
  ReportFilters,
  useLedgerPath
} from "~/modules/accounting/ui/Reports";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";
import { revalidateOnSearchChange } from "~/utils/revalidate";

export const handle: Handle = {
  breadcrumb: msg`Statement of Cash Flows`,
  to: path.to.cashFlowStatement
};

export const shouldRevalidate = revalidateOnSearchChange;

export async function loader({ request }: LoaderFunctionArgs) {
  const { api } = await authorize(
    request,
    Permissions.Accounting.Reporting.View
  );

  const url = new URL(request.url);
  // Invalid params fall back to defaults — a bad bookmark must not 500
  const parsed = financialReportParamsValidator.safeParse(
    Object.fromEntries(url.searchParams.entries())
  );
  const companiesParam = parsed.success
    ? (parsed.data.companies ?? undefined)
    : undefined;
  const startDateParam = parsed.success
    ? (parsed.data.startDate ?? undefined)
    : undefined;
  const endDateParam = parsed.success
    ? (parsed.data.endDate ?? undefined)
    : undefined;
  const columns = parsed.success ? parsed.data.columns : ("month" as const);
  const showTranslatedParam = parsed.success
    ? parsed.data.showTranslated
    : false;

  const result = await api.accounting.getCashFlowStatement({
    companies: companiesParam,
    startDate: startDateParam,
    endDate: endDateParam,
    columns,
    showTranslated: showTranslatedParam
  });

  if (result.error) {
    if (result.error.category === "notFound") {
      throw new Response("Company not found", { status: 404 });
    }
    throw redirect(
      path.to.accounting,
      await flash(
        request,
        error(result.error, "Failed to load statement of cash flows")
      )
    );
  }

  return result.data;
}

export default function CashFlowStatementRoute() {
  const {
    statement,
    periods,
    columns,
    companies,
    selectedCompanyIds,
    showTranslated,
    isMultiCompany,
    isForeignCurrency,
    parentCurrency,
    fiscalStartMonth
  } = useLoaderData<typeof loader>();
  const currencies = reportCurrencies(companies, selectedCompanyIds);
  const { t } = useLingui();
  const ledgerPath = useLedgerPath(path.to.cashFlowStatementAccount);
  const [search, setSearch] = useState("");
  const { locale } = useLocale();

  const labels = useMemo<CashFlowLabels>(
    () => ({
      operatingActivities: t`Operating Activities`,
      netIncome: t`Net Income`,
      nonCashAdjustments: t`Adjustments for Non-Cash Items`,
      workingCapital: t`Changes in Operating Assets and Liabilities`,
      netCashFromOperating: t`Net Cash from Operating Activities`,
      investingActivities: t`Investing Activities`,
      netCashFromInvesting: t`Net Cash from Investing Activities`,
      financingActivities: t`Financing Activities`,
      netCashFromFinancing: t`Net Cash from Financing Activities`,
      fxEffectOnCash: t`Effect of Exchange Rate Changes on Cash`,
      cashSummary: t`Cash Summary`,
      netChangeInCash: t`Net Increase (Decrease) in Cash`,
      beginningCash: t`Cash at Beginning of Period`,
      endingCash: t`Cash at End of Period`
    }),
    [t]
  );

  return (
    <VStack spacing={0} className="h-full">
      <h1 className="sr-only">
        <Trans>Statement of Cash Flows</Trans>
      </h1>
      <ReportFilters
        companies={companies}
        selectedCompanyIds={selectedCompanyIds}
        isMultiCompany={isMultiCompany}
        isForeignCurrency={isForeignCurrency}
        parentCurrency={parentCurrency}
        periodVariant="range"
        fiscalStartMonth={fiscalStartMonth}
        showColumns
        onDownload={() =>
          exportCashFlowStatement({
            statement,
            periods: periods.map((bucket) => ({
              ...bucket,
              label:
                columns === "total"
                  ? t`Total`
                  : getPeriodColumnLabel(bucket, columns, locale) +
                    (bucket.isPartial ? " (To Date)" : "")
            })),
            labels,
            totalLabel: t`Total`,
            search,
            filename: "cash-flow-statement.csv"
          })
        }
        search={search}
        onSearchChange={setSearch}
      />
      <CashFlowStatementTree
        nativeCurrency={currencies.nativeCurrency}
        statement={statement}
        periods={periods}
        columns={columns}
        showTranslated={showTranslated}
        parentCurrency={parentCurrency}
        search={search}
        ledgerPath={ledgerPath}
      />
      <RecordOutlet context={currencies} />
    </VStack>
  );
}

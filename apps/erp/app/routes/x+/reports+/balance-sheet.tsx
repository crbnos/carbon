// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { RecordOutlet, VStack } from "@carbon/react";
import {
  computeReportPeriodBuckets,
  defaultReportRange
} from "@carbon/utils/accounting";
import { datetime } from "@carbon/utils/datetime";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useLocale } from "@react-aria/i18n";
import { useState } from "react";
import { type LoaderFunctionArgs, useLoaderData } from "react-router";
import { financialReportParamsValidator } from "~/modules/accounting/accounting.models";
import {
  applyCtaToReportPeriodSeriesForReport,
  getConsolidatedPeriodSeriesForReport,
  getFinancialStatementPeriodSeries,
  getReportFiscalStartMonth
} from "~/modules/accounting/accounting.service";
import {
  reportCurrencies,
  selectReportCompanyIds
} from "~/modules/accounting/accounting.utils";
import {
  exportPeriodReport,
  getPeriodColumnLabel,
  MultiPeriodStatementTree,
  ReportFilters,
  useLedgerPath
} from "~/modules/accounting/ui/Reports";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";
import { revalidateOnSearchChange } from "~/utils/revalidate";

export const handle: Handle = {
  breadcrumb: msg`Balance Sheet`,
  to: path.to.balanceSheet
};

export const shouldRevalidate = revalidateOnSearchChange;

export async function loader({ request }: LoaderFunctionArgs) {
  const { client, companyId, companyGroupId, api } = await authorize(
    request,
    Permissions.Accounting.Reporting.View
  );

  const url = new URL(request.url);
  // Invalid params fall back to defaults — a bad bookmark must not 500
  const parsed = financialReportParamsValidator.safeParse(
    Object.fromEntries(url.searchParams.entries())
  );
  const companiesParam = parsed.success
    ? (parsed.data.companies ?? null)
    : null;
  const startDateParam = parsed.success
    ? (parsed.data.startDate ?? null)
    : null;
  const endDateParam = parsed.success ? (parsed.data.endDate ?? null) : null;
  const columns = parsed.success ? parsed.data.columns : ("month" as const);
  const showTranslatedParam = parsed.success
    ? parsed.data.showTranslated
    : false;

  const companies = await api.accounting.getCompaniesInGroup({});
  if (companies.error) {
    throw redirect(
      path.to.accounting,
      await flash(
        request,
        error(companies.error, "Failed to load report companies")
      )
    );
  }
  const companiesList = companies.data ?? [];
  const parentCompany = companiesList.find((c) => !c.parentCompanyId);
  const parentCurrency = parentCompany?.baseCurrencyCode ?? null;

  const selectedCompanyIds = selectReportCompanyIds(
    companiesParam,
    companiesList.map((c) => c.id),
    companyId
  );
  const isMultiCompany = (selectedCompanyIds?.length ?? 0) > 1;
  const reportingCompany = companiesList.find(
    (c) => c.id === (isMultiCompany ? companyId : selectedCompanyIds?.[0])
  );
  if (!selectedCompanyIds || !reportingCompany) {
    throw new Response("Company not found", { status: 404 });
  }
  const fiscalYear = await getReportFiscalStartMonth(
    companyGroupId,
    reportingCompany.id
  );
  if (fiscalYear.error) {
    throw redirect(
      path.to.accounting,
      await flash(
        request,
        error(fiscalYear.error, "Failed to load fiscal year settings")
      )
    );
  }
  const fiscalStartMonth = fiscalYear.data;

  // Default range: last 6 months to date (in the company's business timezone) —
  // the current partial month plus the five preceding whole months.
  const range = defaultReportRange(
    endDateParam ?? datetime.today(reportingCompany.timezone).toString()
  );
  const endDate = range.endDate;
  const startDate = startDateParam ?? range.startDate;

  const buckets = computeReportPeriodBuckets(
    startDate,
    endDate,
    columns,
    fiscalStartMonth
  );

  if (isMultiCompany && parentCurrency) {
    const consolidated = await getConsolidatedPeriodSeriesForReport(
      client,
      companyGroupId,
      selectedCompanyIds,
      parentCurrency,
      { buckets, includeCurrentYearEarnings: true }
    );

    if (consolidated.error || !consolidated.data) {
      throw redirect(
        path.to.accounting,
        await flash(
          request,
          error(
            consolidated.error,
            "Failed to translate a subsidiary's balances"
          )
        )
      );
    }

    const adjusted = await applyCtaToReportPeriodSeriesForReport(
      request,
      parentCompany!.id,
      {
        accounts: consolidated.data,
        bucketKeys: buckets.map((bucket) => bucket.key),
        ctaByBucket: consolidated.ctaByBucket
      }
    );
    if (adjusted.error || !adjusted.data) {
      throw redirect(
        path.to.accounting,
        await flash(
          request,
          error(adjusted.error, "Failed to apply currency translation")
        )
      );
    }
    const balanceSheetAccounts = adjusted.data.filter(
      (a) => a.incomeBalance === "Balance Sheet"
    );

    return {
      balanceSheet: balanceSheetAccounts,
      periods: buckets,
      columns,
      companies: companiesList,
      selectedCompanyIds,
      showTranslated: true,
      isMultiCompany: true,
      isForeignCurrency: false,
      parentCurrency,
      fiscalStartMonth
    };
  }

  // Single company
  const isForeignCurrency =
    !!parentCurrency &&
    !!reportingCompany.baseCurrencyCode &&
    reportingCompany.baseCurrencyCode !== parentCurrency;
  const showTranslated = showTranslatedParam && isForeignCurrency;

  const series = await getFinancialStatementPeriodSeries(
    client,
    companyGroupId,
    reportingCompany.id,
    {
      buckets,
      includeCurrentYearEarnings: true,
      includeLedgerClose: true,
      fiscalStartMonth,
      ...(showTranslated && parentCurrency
        ? { translate: { targetCurrency: parentCurrency } }
        : {})
    }
  );

  if (series.error) {
    throw redirect(
      path.to.accounting,
      await flash(request, error(series.error, "Failed to load balance sheet"))
    );
  }

  let accounts = series.data ?? [];
  if (showTranslated) {
    const adjusted = await applyCtaToReportPeriodSeriesForReport(
      request,
      parentCompany!.id,
      {
        accounts,
        bucketKeys: buckets.map((bucket) => bucket.key),
        ctaByBucket: series.ctaByBucket
      }
    );
    if (adjusted.error || !adjusted.data) {
      throw redirect(
        path.to.accounting,
        await flash(
          request,
          error(adjusted.error, "Failed to apply currency translation")
        )
      );
    }
    accounts = adjusted.data;
  }
  const balanceSheetAccounts = accounts.filter(
    (a) => a.incomeBalance === "Balance Sheet"
  );

  return {
    balanceSheet: balanceSheetAccounts,
    periods: buckets,
    columns,
    companies: companiesList,
    selectedCompanyIds,
    showTranslated,
    isMultiCompany: false,
    isForeignCurrency,
    parentCurrency,
    fiscalStartMonth
  };
}

export default function BalanceSheetRoute() {
  const {
    balanceSheet,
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
  const ledgerPath = useLedgerPath(path.to.balanceSheetLedger);
  const [search, setSearch] = useState("");
  const { locale } = useLocale();

  return (
    <VStack spacing={0} className="h-full">
      <h1 className="sr-only">
        <Trans>Balance Sheet</Trans>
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
          exportPeriodReport({
            accounts: balanceSheet,
            periods: periods.map((bucket) => ({
              ...bucket,
              label:
                getPeriodColumnLabel(bucket, columns, locale) +
                (bucket.isPartial ? " (To Date)" : "")
            })),
            measure: "balanceAtDate",
            showTranslated,
            search,
            filename: "balance-sheet.csv"
          })
        }
        search={search}
        onSearchChange={setSearch}
      />
      <MultiPeriodStatementTree
        nativeCurrency={currencies.nativeCurrency}
        data={balanceSheet}
        periods={periods}
        columns={columns}
        measure="balanceAtDate"
        showTranslated={showTranslated}
        parentCurrency={parentCurrency}
        search={search}
        ledgerPath={ledgerPath}
      />
      <RecordOutlet context={currencies} />
    </VStack>
  );
}

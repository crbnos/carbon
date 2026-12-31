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
  getConsolidatedPeriodSeriesForReport,
  getFinancialStatementPeriodSeries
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
import { months } from "~/modules/shared/shared.models";
import { getCompanyTimeZone } from "~/modules/shared/shared.service";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";
import { revalidateOnSearchChange } from "~/utils/revalidate";

export const handle: Handle = {
  breadcrumb: msg`Income Statement`,
  to: path.to.incomeStatement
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

  const [companies, fiscalYearSettings] = await Promise.all([
    api.accounting.getCompaniesInGroup({}),
    api.accounting.getFiscalYearSettings({})
  ]);
  const fiscalStartMonth =
    months.indexOf(fiscalYearSettings.data?.startMonth ?? "January") + 1;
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
  if (!selectedCompanyIds) {
    throw new Response("Company not found", { status: 404 });
  }
  const isMultiCompany = selectedCompanyIds.length > 1;

  // Default range: last 6 months to date (in the company's business timezone) —
  // the current partial month plus the five preceding whole months.
  const range = defaultReportRange(
    endDateParam ??
      datetime.today(await getCompanyTimeZone(client, companyId)).toString()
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
      { buckets }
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

    return {
      incomeStatement: consolidated.data.filter(
        (a) => a.incomeBalance === "Income Statement"
      ),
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
  const selectedCompanyId = selectedCompanyIds[0]!;
  const selectedCompany = companiesList.find((c) => c.id === selectedCompanyId);
  const isForeignCurrency =
    !!parentCurrency &&
    !!selectedCompany?.baseCurrencyCode &&
    selectedCompany.baseCurrencyCode !== parentCurrency;
  const showTranslated = showTranslatedParam && isForeignCurrency;

  const series = await getFinancialStatementPeriodSeries(
    client,
    companyGroupId,
    selectedCompanyId,
    {
      buckets,
      ...(showTranslated && parentCurrency
        ? { translate: { targetCurrency: parentCurrency } }
        : {})
    }
  );

  if (series.error) {
    throw redirect(
      path.to.accounting,
      await flash(
        request,
        error(series.error, "Failed to load income statement")
      )
    );
  }

  return {
    incomeStatement: (series.data ?? []).filter(
      (a) => a.incomeBalance === "Income Statement"
    ),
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

export default function IncomeStatementRoute() {
  const {
    incomeStatement,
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
  const ledgerPath = useLedgerPath(path.to.incomeStatementLedger);
  const [search, setSearch] = useState("");
  const { locale } = useLocale();

  return (
    <VStack spacing={0} className="h-full">
      <h1 className="sr-only">
        <Trans>Income Statement</Trans>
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
            accounts: incomeStatement,
            periods: periods.map((bucket) => ({
              ...bucket,
              label:
                getPeriodColumnLabel(bucket, columns, locale) +
                (bucket.isPartial ? " (To Date)" : "")
            })),
            measure: "netChange",
            showTranslated,
            search,
            filename: "income-statement.csv"
          })
        }
        search={search}
        onSearchChange={setSearch}
      />
      <MultiPeriodStatementTree
        nativeCurrency={currencies.nativeCurrency}
        data={incomeStatement}
        periods={periods}
        columns={columns}
        measure="netChange"
        showTranslated={showTranslated}
        parentCurrency={parentCurrency}
        search={search}
        ledgerPath={ledgerPath}
      />
      <RecordOutlet context={currencies} />
    </VStack>
  );
}

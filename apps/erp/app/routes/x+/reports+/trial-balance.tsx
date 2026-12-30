// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { RecordOutlet, VStack } from "@carbon/react";
import { defaultReportRange } from "@carbon/utils/accounting";
import { datetime } from "@carbon/utils/datetime";
import { redirect } from "@carbon/utils/redirect";
import { msg } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useState } from "react";
import { type LoaderFunctionArgs, useLoaderData } from "react-router";
import { financialReportParamsValidator } from "~/modules/accounting/accounting.models";
import {
  getConsolidatedBalancesForReport,
  getReportFiscalStartMonth,
  getTrialBalance,
  translateCompanyBalances
} from "~/modules/accounting/accounting.service";
import {
  reportCurrencies,
  selectReportCompanyIds
} from "~/modules/accounting/accounting.utils";
import type { Chart } from "~/modules/accounting/types";
import {
  exportTrialBalance,
  ReportFilters,
  TrialBalanceList,
  useLedgerPath
} from "~/modules/accounting/ui/Reports";
import { getCompanyTimeZone } from "~/modules/shared/shared.service";
import type { Handle } from "~/utils/handle";
import { path } from "~/utils/path";
import { revalidateOnSearchChange } from "~/utils/revalidate";

export const handle: Handle = {
  breadcrumb: msg`Trial Balance`,
  to: path.to.trialBalance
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
  if (!selectedCompanyIds) {
    throw new Response("Company not found", { status: 404 });
  }
  const isMultiCompany = selectedCompanyIds.length > 1;

  // The selected company's year: one company's balances close on its own
  // fiscal year end, and the date presets follow the same year.
  const fiscalYear = await getReportFiscalStartMonth(
    companyGroupId,
    isMultiCompany ? companyId : selectedCompanyIds[0]!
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

  // Default to the trailing six months, matching every other range report
  // (previously trial balance alone defaulted to all-time).
  const range = defaultReportRange(
    endDateParam ??
      datetime.today(await getCompanyTimeZone(client, companyId)).toString()
  );
  const startDate = startDateParam ?? range.startDate;
  const endDate = endDateParam ?? range.endDate;

  if (isMultiCompany && parentCurrency) {
    const consolidated = await getConsolidatedBalancesForReport(
      client,
      companyGroupId,
      selectedCompanyIds,
      parentCurrency,
      endDate,
      startDate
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
      trialBalance: consolidated.data as (Chart & {
        translatedBalance?: number;
        exchangeRate?: number;
      })[],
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
  const selectedCompanyId = selectedCompanyIds[0];
  const balances = await getTrialBalance(
    client,
    companyGroupId,
    selectedCompanyId!,
    { startDate, endDate, fiscalStartMonth }
  );

  if (balances.error) {
    throw redirect(
      path.to.accounting,
      await flash(
        request,
        error(balances.error, "Failed to load trial balance")
      )
    );
  }

  const selectedCompany = companiesList.find((c) => c.id === selectedCompanyId);
  const isForeignCurrency =
    !!parentCurrency &&
    !!selectedCompany?.baseCurrencyCode &&
    selectedCompany.baseCurrencyCode !== parentCurrency;

  let accounts = (balances.data ?? []) as (Omit<
    Chart,
    "allowability" | "elementOfCost" | "unallowableReason"
  > & {
    translatedBalance?: number;
    exchangeRate?: number;
  })[];

  if (showTranslatedParam && isForeignCurrency && parentCurrency) {
    const translation = await translateCompanyBalances(
      client,
      companyGroupId,
      selectedCompanyId!,
      parentCurrency,
      endDate,
      startDate,
      balances.data ?? []
    );

    // Rendering untranslated numbers under a translated header with no signal
    // is worse than refusing — surface the failure.
    if (translation.error) {
      throw redirect(
        path.to.accounting,
        await flash(
          request,
          error(translation.error, "Failed to translate balances")
        )
      );
    }

    if (translation.data) {
      const translationMap = new Map(
        translation.data.map((t) => [t.accountId, t])
      );

      accounts = accounts.map((account) => {
        const t = translationMap.get(account.id);
        if (t) {
          return {
            ...account,
            translatedBalance: Number(t.translatedBalance),
            exchangeRate: Number(t.exchangeRate)
          };
        }
        return account;
      });
    }
  }

  return {
    trialBalance: accounts,
    companies: companiesList,
    selectedCompanyIds,
    showTranslated: showTranslatedParam && isForeignCurrency,
    isMultiCompany: false,
    isForeignCurrency,
    parentCurrency,
    fiscalStartMonth
  };
}

export default function TrialBalanceRoute() {
  const {
    trialBalance,
    companies,
    selectedCompanyIds,
    showTranslated,
    isMultiCompany,
    isForeignCurrency,
    parentCurrency,
    fiscalStartMonth
  } = useLoaderData<typeof loader>();
  const currencies = reportCurrencies(companies, selectedCompanyIds);
  const ledgerPath = useLedgerPath(path.to.trialBalanceLedger);
  const [search, setSearch] = useState("");

  return (
    <VStack spacing={0} className="h-full">
      <h1 className="sr-only">
        <Trans>Trial Balance</Trans>
      </h1>
      <ReportFilters
        companies={companies}
        selectedCompanyIds={selectedCompanyIds}
        isMultiCompany={isMultiCompany}
        isForeignCurrency={isForeignCurrency}
        parentCurrency={parentCurrency}
        fiscalStartMonth={fiscalStartMonth}
        onDownload={() =>
          exportTrialBalance({
            translatedOnly: currencies.nativeCurrency === null,
            accounts: trialBalance,
            showTranslated,
            parentCurrency,
            search,
            filename: "trial-balance.csv"
          })
        }
        search={search}
        onSearchChange={setSearch}
      />
      <TrialBalanceList
        nativeCurrency={currencies.nativeCurrency}
        data={trialBalance}
        showTranslated={showTranslated}
        parentCurrency={parentCurrency}
        search={search}
        ledgerPath={ledgerPath}
      />
      <RecordOutlet context={currencies} />
    </VStack>
  );
}

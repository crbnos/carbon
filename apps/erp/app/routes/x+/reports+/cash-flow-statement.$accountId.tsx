// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error, notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { datetime } from "@carbon/utils/datetime";
import { redirect } from "@carbon/utils/redirect";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import {
  financialReportParamsValidator,
  journalLinesReadGate
} from "~/modules/accounting/accounting.models";
import { getAccountLedgerPage } from "~/modules/accounting/accounting.service";
import {
  ledgerDrawerDates,
  selectReportCompanyIds
} from "~/modules/accounting/accounting.utils";
import { AccountLedgerDrawer } from "~/modules/accounting/ui/Reports";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, companyGroupId, api } = await authorize(
    request,
    Permissions.all(Permissions.Accounting.Reporting.View, journalLinesReadGate)
  );

  const { accountId } = params;
  if (!accountId) throw notFound("accountId not found");

  const url = new URL(request.url);
  const searchParams = new URLSearchParams(url.search);
  // Parsed as the report does, so a malformed date falls back to its defaults.
  const parsed = financialReportParamsValidator.safeParse(
    Object.fromEntries(searchParams.entries())
  );
  const report = parsed.success ? parsed.data : null;
  const companiesParam = report?.companies ?? null;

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
  const selectedCompanyIds = selectReportCompanyIds(
    companiesParam,
    companiesList.map((c) => c.id),
    companyId
  );
  const isConsolidated = (selectedCompanyIds?.length ?? 0) > 1;
  const reportingCompany = companiesList.find(
    (c) => c.id === (isConsolidated ? companyId : selectedCompanyIds?.[0])
  );
  if (!selectedCompanyIds || !reportingCompany) {
    throw notFound("Company not found");
  }
  const selectedCompanyId = isConsolidated ? null : reportingCompany.id;

  const { startDate, endDate } = await ledgerDrawerDates(
    "incomeStatement",
    report,
    async () => datetime.today(reportingCompany.timezone).toString()
  );

  const [account, ledger] = await Promise.all([
    api.accounting.getAccount({ accountId }),
    // A later page (`?after=`) is read for its lines only.
    getAccountLedgerPage(client, {
      accountId,
      companyGroupId,
      companyId: selectedCompanyId,
      consolidated: isConsolidated,
      startDate,
      endDate,
      after: searchParams.get("after")
    })
  ]);

  if (account.error || !account.data) {
    throw redirect(
      path.to.cashFlowStatement,
      await flash(request, error(account.error, "Failed to load account"))
    );
  }

  return {
    account: account.data,
    ...ledger,
    startDate,
    endDate
  };
}

export default function CashFlowStatementLedgerRoute() {
  const { account, lines, count, nextCursor, summary, startDate, endDate } =
    useLoaderData<typeof loader>();

  return (
    <AccountLedgerDrawer
      account={account}
      lines={lines}
      count={count}
      summary={summary}
      startDate={startDate}
      endDate={endDate}
      nextCursor={nextCursor}
      backTo={path.to.cashFlowStatement}
    />
  );
}

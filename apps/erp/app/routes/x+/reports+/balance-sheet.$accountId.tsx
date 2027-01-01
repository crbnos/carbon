// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error, notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { sumDecimals } from "@carbon/database/precision";
import { datetime } from "@carbon/utils/datetime";
import { redirect } from "@carbon/utils/redirect";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { useRouteData } from "~/hooks";
import {
  financialReportParamsValidator,
  journalLinesReadGate
} from "~/modules/accounting/accounting.models";
import { getAccountLedgerPage } from "~/modules/accounting/accounting.service";
import { ledgerDrawerDates } from "~/modules/accounting/accounting.utils";
import type { ChartPeriodSeries } from "~/modules/accounting/types";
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
  const isConsolidated = companiesParam === "all";
  const selectedCompanyId = isConsolidated ? null : companiesParam || companyId;
  const { startDate, endDate } = await ledgerDrawerDates(
    "balanceSheet",
    report,
    async () => {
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
      const company = companies.data?.find(
        (c) => c.id === (selectedCompanyId ?? companyId)
      );
      if (!company) throw notFound("Company not found");
      return datetime.today(company.timezone).toString();
    }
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
      path.to.balanceSheet,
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

export default function BalanceSheetLedgerRoute() {
  const { account, lines, count, nextCursor, summary, startDate, endDate } =
    useLoaderData<typeof loader>();
  // The drawer reads posted lines through the last displayed date. The parent
  // already calculated every company's virtual close in ledger currency.
  const sheet = useRouteData<{
    balanceSheet: ChartPeriodSeries[];
    periods: { key: string }[];
  }>(path.to.balanceSheet);
  const key = sheet?.periods.at(-1)?.key;
  const close = key
    ? sheet?.balanceSheet.find((row) => row.id === account.id)?.periods[key]
        ?.yearEndClose
    : undefined;

  return (
    <AccountLedgerDrawer
      account={account}
      lines={lines}
      count={count}
      summary={
        close
          ? {
              ...summary,
              close,
              closing: sumDecimals([summary.closing, close])
            }
          : summary
      }
      startDate={startDate}
      endDate={endDate}
      nextCursor={nextCursor}
      backTo={path.to.balanceSheet}
    />
  );
}

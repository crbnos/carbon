// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { error, notFound } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { defaultReportRange } from "@carbon/utils/accounting";
import { datetime } from "@carbon/utils/datetime";
import { redirect } from "@carbon/utils/redirect";
import type { LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { financialReportParamsValidator } from "~/modules/accounting/accounting.models";
import { getAccountLedgerPage } from "~/modules/accounting/accounting.service";
import { accountLedgerPermission } from "~/modules/accounting/accounting.utils";
import { AccountLedgerDrawer } from "~/modules/accounting/ui/Reports";
import { getCompanyTimeZone } from "~/modules/shared/shared.service";
import { path } from "~/utils/path";

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId, companyGroupId, api } = await authorize(request, {
    "accounting.reporting": "View",
    ...accountLedgerPermission
  });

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
  // The report's own default range, so a row opened with no dates in the URL
  // shows the same window.
  const range = defaultReportRange(
    report?.endDate ??
      datetime.today(await getCompanyTimeZone(client, companyId)).toString()
  );
  const startDate = report?.startDate ?? range.startDate;
  const endDate = range.endDate;
  const isConsolidated = companiesParam === "all";
  const selectedCompanyId = isConsolidated
    ? null
    : (companiesParam ?? companyId);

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
      path.to.incomeStatement,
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

export default function IncomeStatementLedgerRoute() {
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
      backTo={path.to.incomeStatement}
    />
  );
}

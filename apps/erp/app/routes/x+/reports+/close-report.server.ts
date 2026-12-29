// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

// Sales Detail and Production read the same URL on the page and in their
// downloads: the period, the tab and the table's search, filters and sorts.

import { dataOrThrow } from "@carbon/api/carbon.server";
import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { defaultReportRange } from "@carbon/utils/accounting";
import { datetime } from "@carbon/utils/datetime";
import {
  type CloseReportKey,
  closeReportTabs,
  financialReportParamsValidator
} from "~/modules/accounting/accounting.models";
import { getFiscalYearSettings } from "~/modules/accounting/accounting.service";
import { months } from "~/modules/shared/shared.models";
import { getCompanyTimeZone } from "~/modules/shared/shared.service";
import { decodeOffsetToken, encodeOffsetToken } from "~/utils/cursor";
import { PAGE_SIZE } from "~/utils/pagination";
import { getGenericQueryFilters } from "~/utils/query";

export async function resolveCloseReportRequest<K extends CloseReportKey>(
  request: Request,
  reportKey: K
) {
  const { api, client, companyId, userId, permissions } = await authorize(
    request,
    Permissions.Accounting.Reporting.View
  );

  const { searchParams } = new URL(request.url);
  // Invalid dates fall back to the default range: a bad bookmark must not 500.
  const parsed = financialReportParamsValidator.safeParse(
    Object.fromEntries(searchParams.entries())
  );
  // The Trial Balance's default window, so the two open on the same period.
  const range = defaultReportRange(
    parsed.data?.endDate ??
      datetime.today(await getCompanyTimeZone(client, companyId)).toString()
  );
  const { sorts, filters } = getGenericQueryFilters(searchParams);
  const tabs: readonly (typeof closeReportTabs)[K][number][] =
    closeReportTabs[reportKey];

  return {
    api,
    client,
    companyId,
    userId,
    permissions,
    tab: tabs.find((key) => key === searchParams.get("tab")) ?? tabs[0]!,
    period: {
      startDate: parsed.data?.startDate ?? range.startDate,
      endDate: parsed.data?.endDate ?? range.endDate
    },
    query: { search: searchParams.get("search"), sorts, filters },
    offset: decodeOffsetToken(searchParams.get("after")),
    viewId: searchParams.get("view")
  };
}

type CloseReportRequest = Awaited<ReturnType<typeof resolveCloseReportRequest>>;

/** What both pages show around the report: its saved views and the period's
 *  presets. */
export async function closeReportFrame(
  {
    api,
    client,
    companyId,
    userId,
    viewId
  }: Pick<
    CloseReportRequest,
    "api" | "client" | "companyId" | "userId" | "viewId"
  >,
  reportKey: CloseReportKey
) {
  const [views, fiscalYearSettings] = await Promise.all([
    api.accounting.getReportViews({ reportKey }),
    // Direct: the report needs the fiscal year without the Fiscal Year page.
    getFiscalYearSettings(client, companyId)
  ]);
  const savedViews = views.data ?? [];
  return {
    savedViews,
    activeViewId: savedViews.find((view) => view.id === viewId)?.id ?? null,
    currentUserId: userId,
    fiscalStartMonth:
      months.indexOf(fiscalYearSettings.data?.startMonth ?? "January") + 1
  };
}

/**
 * The data of a report read. A refusal the URL caused, such as a filter the
 * report does not have, is answered as one and not as a server error.
 */
export function reportData<
  R extends {
    data: unknown;
    error: { message: string; status?: number } | null;
  }
>(result: R) {
  const { error } = result;
  if (error?.status && error.status < 500) {
    throw new Response(error.message, { status: error.status });
  }
  return dataOrThrow(result);
}

/** The `?after=` token of the page after the one at `offset`, or null. */
export function nextPageToken(offset: number, count: number) {
  const next = offset + PAGE_SIZE;
  return next < count ? encodeOffsetToken(next) : null;
}

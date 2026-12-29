// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useCallback } from "react";
import { useUrlParams } from "~/hooks";
import {
  type CloseReportKey,
  closeReportKeys,
  closeReportTabs,
  closeReportViewValidator
} from "~/modules/accounting/accounting.models";
import type { ReportView } from "~/modules/accounting/types";
import { path } from "~/utils/path";

const reportPaths: Record<CloseReportKey, string> = {
  "sales-detail": path.to.salesDetailReport,
  production: path.to.productionReport
};

/** The downloads of each report, for its tables' Export menu. */
export const salesDetailExport = {
  csv: path.to.salesDetailReportCsv,
  xlsx: path.to.salesDetailReportExcel
};
export const productionExport = {
  csv: path.to.productionReportCsv,
  xlsx: path.to.productionReportExcel
};

/** A place in a close report: a tab and what it is narrowed to. */
export type CloseReportTarget<K extends CloseReportKey = CloseReportKey> = {
  tab?: (typeof closeReportTabs)[K][number];
  /** `column:operator:value`, as the table writes them. */
  filters?: string[];
  sorts?: string[];
  viewId?: string;
};

export type CloseReportLink<K extends CloseReportKey> = (
  target: CloseReportTarget<K>
) => string;

/** The URL of a place in a close report, in the period of `params`. */
export function closeReportPath(
  reportKey: CloseReportKey,
  { tab, filters = [], sorts = [], viewId }: CloseReportTarget,
  params = new URLSearchParams()
): string {
  const next = new URLSearchParams();
  if (tab && tab !== closeReportTabs[reportKey][0]) next.set("tab", tab);
  for (const key of ["startDate", "endDate"]) {
    const value = params.get(key);
    if (value) next.set(key, value);
  }
  if (viewId) next.set("view", viewId);
  for (const filter of filters) next.append("filter", filter);
  for (const sort of sorts) next.append("sort", sort);
  const query = next.toString();
  return query ? `${reportPaths[reportKey]}?${query}` : reportPaths[reportKey];
}

/** Links inside a close report that keep the period on screen. */
export function useCloseReportLink<K extends CloseReportKey>(
  reportKey: K
): CloseReportLink<K> {
  const [params] = useUrlParams();
  const startDate = params.get("startDate");
  const endDate = params.get("endDate");
  return useCallback(
    (target) =>
      closeReportPath(
        reportKey,
        target,
        new URLSearchParams([
          ...(startDate ? [["startDate", startDate]] : []),
          ...(endDate ? [["endDate", endDate]] : [])
        ])
      ),
    [reportKey, startDate, endDate]
  );
}

/** Where a saved view opens. A close report's view carries its tab, filters
 *  and order into the URL; an analytics report reads its own by id. */
export function reportViewPath(
  view: Pick<ReportView, "id" | "reportKey" | "config">,
  params?: URLSearchParams
): string {
  const reportKey = closeReportKeys.find((key) => key === view.reportKey);
  if (!reportKey) {
    return `${path.to.analyticsReport(view.reportKey)}?view=${view.id}`;
  }
  const config = closeReportViewValidator.safeParse(view.config);
  return closeReportPath(
    reportKey,
    {
      viewId: view.id,
      ...(config.success
        ? {
            tab: closeReportTabs[reportKey].find(
              (tab) => tab === config.data.tab
            ),
            filters: config.data.filters,
            sorts: config.data.sorts
          }
        : {})
    },
    params
  );
}

/** The lines of one account in the General Ledger, from one source or all. */
export function generalLedgerPath({
  accountId,
  sourceType,
  startDate,
  endDate
}: {
  accountId: string;
  sourceType?: string;
  startDate: string;
  endDate: string;
}): string {
  const params = new URLSearchParams({ startDate, endDate });
  params.append("filter", `accountId:eq:${accountId}`);
  if (sourceType) params.append("filter", `sourceType:eq:${sourceType}`);
  return `${path.to.generalLedger}?${params}`;
}

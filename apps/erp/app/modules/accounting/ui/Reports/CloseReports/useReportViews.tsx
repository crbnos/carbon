// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { useNavigate } from "react-router";
import { AppBarAction } from "~/components/New";
import type { TableColumnsState } from "~/components/Table/rememberedState";
import { useUrlParams } from "~/hooks";
import {
  type CloseReportKey,
  closeReportViewValidator
} from "~/modules/accounting/accounting.models";
import type { ReportView } from "~/modules/accounting/types";
import ReportViewMenu from "~/modules/accounting/ui/Reports/ReportViewMenu";
import { reportViewPath } from "./closeReportLinks";

/** The saved views of a close report, as its loader returns them. */
export type CloseReportViews = {
  reportKey: CloseReportKey;
  tab: string;
  savedViews: ReportView[];
  activeViewId: string | null;
  currentUserId: string;
};

/** The `pageViews` of a close report's table: the open view's columns and the
 *  menu that saves the ones on screen. */
export function useReportViews({
  reportKey,
  tab,
  savedViews,
  activeViewId,
  currentUserId
}: CloseReportViews) {
  const [params] = useUrlParams();
  const navigate = useNavigate();
  const activeView = savedViews.find((view) => view.id === activeViewId);
  const config = closeReportViewValidator.safeParse(activeView?.config);

  return {
    current:
      activeView && config.success && config.data.tab === tab
        ? { id: activeView.id, name: activeView.name, ...config.data }
        : null,
    renderMenu: (columns: TableColumnsState) => (
      <AppBarAction>
        <ReportViewMenu
          reportKey={reportKey}
          state={{
            tab,
            filters: params.getAll("filter").filter(Boolean),
            sorts: params.getAll("sort").filter(Boolean),
            ...columns
          }}
          savedViews={savedViews}
          activeViewId={activeViewId}
          currentUserId={currentUserId}
          onSelect={(view) => navigate(reportViewPath(view, params))}
        />
      </AppBarAction>
    )
  };
}

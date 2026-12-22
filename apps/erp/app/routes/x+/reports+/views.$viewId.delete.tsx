// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { assertIsPost, error, success } from "@carbon/auth";
import { authorize } from "@carbon/auth/auth.server";
import { flash } from "@carbon/auth/session.server";
import { Permissions } from "@carbon/database/access";
import { redirect } from "@carbon/utils/redirect";
import type { ActionFunctionArgs } from "react-router";
import { data } from "react-router";
import { deleteReportView } from "~/modules/accounting/accounting.service";
import { path } from "~/utils/path";

/**
 * Delete a saved report view. Posted to by the ConfirmDelete modal on both the
 * reports hub (/x/accounting/reports) and the saved-view menu of a report.
 * On success we redirect back to the referrer with the `view` param stripped, so
 * the report drops the now-dead selection and the hub list refreshes.
 * RLS keeps deletes owner-only.
 */
export async function action({ request, params }: ActionFunctionArgs) {
  assertIsPost(request);
  const { client, companyId } = await authorize(
    request,
    Permissions.Accounting.Reporting.View
  );

  const { viewId } = params;
  if (!viewId) {
    throw new Error("viewId not found");
  }

  const deletion = await deleteReportView(client, viewId, companyId);
  if (deletion.error) {
    return data(
      {},
      await flash(request, error(deletion.error, "Failed to delete view"))
    );
  }

  const referer = request.headers.get("referer");
  let redirectTo: string = path.to.reports;
  if (referer) {
    const url = new URL(referer);
    url.searchParams.delete("view");
    redirectTo = `${url.pathname}${url.search}`;
  }

  throw redirect(redirectTo, await flash(request, success("View deleted")));
}

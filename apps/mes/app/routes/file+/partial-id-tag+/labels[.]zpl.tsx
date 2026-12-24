// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getCarbonServiceRole } from "@carbon/auth/client.server";
import { renderPartialIdTagLabels } from "@carbon/lib/partial-id-tag-render.server";
import type { LoaderFunctionArgs } from "react-router";
import { makePartialIdTagDownload } from "#/services/partial-id-tags.server";
import { MES_URL } from "#/utils/path";

/** The new tags of a log as one ZPL file, one 4x6 label per Active tag. */
export async function loader({ request }: LoaderFunctionArgs) {
  // Any signed-in employee: an operator without the Jobs page tags what they
  // log, and the tags are read as the service role, scoped by companyId. An
  // API key is refused (`makePartialIdTagDownload`).
  const { caller, companyId, userId } = await authorize(request, {});
  const serviceRole = getCarbonServiceRole();

  const download = await makePartialIdTagDownload(serviceRole, {
    request,
    caller,
    companyId,
    userId,
    output: "ZPL",
    render: (labels) =>
      renderPartialIdTagLabels(serviceRole, {
        companyId,
        labels,
        baseUrl: MES_URL,
        format: "zpl"
      })
  });
  if ("refused" in download) return download.refused;

  const headers = new Headers({
    "Content-Type": "application/zpl",
    "Content-Disposition": 'attachment; filename="partial-id-tags.zpl"'
  });
  return new Response(download.file, { status: 200, headers });
}

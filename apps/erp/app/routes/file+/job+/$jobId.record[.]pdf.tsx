// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { getPreferenceHeaders } from "@carbon/utils/headers";
import type { LoaderFunctionArgs } from "react-router";
import { renderProductionRecordPdf } from "~/modules/production/production.pdf";
import { getProductionRecordDownload } from "~/utils/production-record.server";

export async function loader(args: LoaderFunctionArgs) {
  const {
    data,
    jobId,
    auth: { client, companyId }
  } = await getProductionRecordDownload(args, "PDF");
  const { locale } = getPreferenceHeaders(args.request);
  const { body, fileName } = await renderProductionRecordPdf(client, {
    companyId,
    source: { ...data, jobId },
    locale
  });
  return new Response(new Uint8Array(body), {
    status: 200,
    headers: new Headers({
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${fileName}"`
    })
  });
}

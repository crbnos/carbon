// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { renderPickLabelPdf } from "@carbon/lib/pick-label-document.server";
import type { LoaderFunctionArgs } from "react-router";
import {
  authorizePickLabelDownload,
  requirePickLabelDocument
} from "#/services/pickLabel.server";

/**
 * A picked line's pick label as a PDF of one page: at the label size asked
 * for, or 4" x 2" when that size cannot hold one (`pickLabelPdfPageSize`).
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const download = await authorizePickLabelDownload(request, params);
  const document = await requirePickLabelDocument(download);
  const body = await renderPickLabelPdf(document, download.labelSize);

  return new Response(new Uint8Array(body), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="pick-label-${download.pickingListLineId}.pdf"`
    }
  });
}

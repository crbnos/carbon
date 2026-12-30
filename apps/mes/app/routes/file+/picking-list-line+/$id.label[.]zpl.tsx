// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { canHoldPickLabel } from "@carbon/documents/labels";
import { generatePickLabelZPL } from "@carbon/documents/zpl";
import { redirect } from "@carbon/utils/redirect";
import type { LoaderFunctionArgs } from "react-router";
import {
  authorizePickLabelDownload,
  refusePickLabelSize,
  requirePickLabelDocument
} from "#/services/pickLabel.server";
import { path } from "#/utils/path";

/**
 * A picked line's pick label as ZPL, at a thermal label size that can hold
 * one. A size with no ZPL goes to the PDF download.
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const download = await authorizePickLabelDownload(request, params);
  const { labelSize, pickingListLineId } = download;

  if (!labelSize.zpl) {
    throw redirect(
      path.to.file.pickingListLineLabelPdf(pickingListLineId, {
        labelSize: labelSize.id
      })
    );
  }
  if (!canHoldPickLabel(labelSize)) {
    refusePickLabelSize(
      { ...download, labelSizeId: labelSize.id },
      `A pick label needs a label of at least 3" x 2"; ${labelSize.name} is too small.`
    );
  }

  const document = await requirePickLabelDocument(download);
  return new Response(
    generatePickLabelZPL(document.label, labelSize, document.settings),
    {
      status: 200,
      headers: {
        "Content-Type": "application/zpl",
        "Content-Disposition": `attachment; filename="pick-label-${pickingListLineId}.zpl"`
      }
    }
  );
}

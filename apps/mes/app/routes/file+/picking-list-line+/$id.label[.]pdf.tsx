// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { Permissions } from "@carbon/database/access";
import { getPickLabel } from "@carbon/database/pick-labels";
import { PickLabelPDF } from "@carbon/documents/pdf";
import { pickLabelPageSize } from "@carbon/documents/zpl";
import { getMESUrl } from "@carbon/env";
import { renderPdfToBuffer } from "@carbon/lib/document-data.server";
import { getCompanyFormats } from "@carbon/lib/document-edit.server";
import { getLogger } from "@carbon/logger";
import { labelSizes } from "@carbon/utils/labels";
import type { LoaderFunctionArgs } from "react-router";

const log = getLogger("mes", "pick-label");

/**
 * A picked line's pick label as a PDF of one page: at the label size asked
 * for, or 4" x 2" when that size cannot hold one (`pickLabelPageSize`).
 */
export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(
    request,
    Permissions.Mes.Picking.View
  );

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const url = new URL(request.url);
  const labelSizeId = url.searchParams.get("labelSize") || "label4x2";
  const labelSize = labelSizes.find((size) => size.id === labelSizeId);
  if (!labelSize) {
    log.warning("Refused a pick label of an unknown label size", {
      companyId,
      pickingListLineId: id,
      labelSizeId
    });
    return new Response(`Unknown label size ${labelSizeId}`, { status: 400 });
  }

  const [label, formats] = await Promise.all([
    getPickLabel(client, { pickingListLineId: id, companyId }),
    getCompanyFormats(client, companyId)
  ]);
  if (label.error) {
    log.error("Failed to read the picking list line for a pick label", {
      companyId,
      pickingListLineId: id,
      error: label.error
    });
    return new Response(`Could not read picking list line ${id}`, {
      status: 500
    });
  }
  if (!label.data) {
    return new Response(
      "No pick label: the picking list line is missing, cancelled, on a cancelled list, has nothing picked, or its job or item can't be read.",
      { status: 404 }
    );
  }

  const body = await renderPdfToBuffer(
    <PickLabelPDF
      labels={[label.data]}
      mesUrl={getMESUrl()}
      labelSize={pickLabelPageSize(labelSize)}
      formats={formats}
    />
  );

  return new Response(new Uint8Array(body), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="pick-label-${id}.pdf"`
    }
  });
}

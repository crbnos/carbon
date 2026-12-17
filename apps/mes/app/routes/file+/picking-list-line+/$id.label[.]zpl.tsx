// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getPickLabel } from "@carbon/database/pick-labels";
import { canHoldPickLabel, generatePickLabelZPL } from "@carbon/documents/zpl";
import { getMESUrl } from "@carbon/env";
import { getLogger } from "@carbon/logger";
import { labelSizes } from "@carbon/utils/labels";
import { redirect } from "@carbon/utils/redirect";
import type { LoaderFunctionArgs } from "react-router";
import { path } from "#/utils/path";

const log = getLogger("mes", "pick-label");

export async function loader({ request, params }: LoaderFunctionArgs) {
  const { client, companyId } = await authorize(request, {});

  const { id } = params;
  if (!id) throw new Error("Could not find id");

  const url = new URL(request.url);
  const labelSizeId = url.searchParams.get("labelSize") || "label4x2";
  const labelSize = labelSizes.find((size) => size.id === labelSizeId);
  if (!labelSize) {
    return new Response(`Unknown label size ${labelSizeId}`, { status: 400 });
  }

  if (!labelSize.zpl) {
    throw redirect(
      path.to.file.pickingListLineLabelPdf(id, { labelSize: labelSize.id })
    );
  }

  if (!canHoldPickLabel(labelSize)) {
    return new Response(
      `A pick label needs a label of at least 3" x 2"; ${labelSize.name} is too small.`,
      { status: 400 }
    );
  }

  const label = await getPickLabel(client, {
    pickingListLineId: id,
    companyId
  });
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
    return new Response(`Nothing is picked on picking list line ${id}`, {
      status: 404
    });
  }

  return new Response(
    generatePickLabelZPL(label.data, labelSize, getMESUrl()),
    {
      status: 200,
      headers: {
        "Content-Type": "application/zpl",
        "Content-Disposition": `attachment; filename="pick-label-${id}.zpl"`
      }
    }
  );
}

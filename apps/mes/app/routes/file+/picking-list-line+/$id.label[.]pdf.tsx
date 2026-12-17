// SPDX-License-Identifier: AGPL-3.0-only
// Carbon (github.com/crbnos/carbon). Modified or adapted versions of this file,
// including ports, remain AGPLv3; serving them over a network requires releasing their source.

import { authorize } from "@carbon/auth/auth.server";
import { getPickLabel } from "@carbon/database/pick-labels";
import { PickLabelPDF } from "@carbon/documents/pdf";
import { canHoldPickLabel } from "@carbon/documents/zpl";
import { getMESUrl } from "@carbon/env";
import { getLogger } from "@carbon/logger";
import { labelSizes } from "@carbon/utils/labels";
import { redirect } from "@carbon/utils/redirect";
import { renderToStream } from "@react-pdf/renderer";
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

  if (labelSize.zpl) {
    throw redirect(
      path.to.file.pickingListLineLabelZpl(id, { labelSize: labelSize.id })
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

  // One label per page. A sheet size (an Avery sheet) or a smaller size
  // prints one 4" x 2" label per page instead.
  const pageSize =
    !labelSize.rows && canHoldPickLabel(labelSize)
      ? labelSize
      : labelSizes.find((size) => size.id === "label4x2");
  if (!pageSize) throw new Error("Missing label size label4x2");

  const stream = await renderToStream(
    <PickLabelPDF
      labels={[label.data]}
      mesUrl={getMESUrl()}
      labelSize={pageSize}
    />
  );

  const body: Buffer = await new Promise((resolve, reject) => {
    const buffers: Uint8Array[] = [];
    stream.on("data", (data) => {
      buffers.push(data);
    });
    stream.on("end", () => {
      resolve(Buffer.concat(buffers));
    });
    stream.on("error", reject);
  });

  const headers = new Headers({ "Content-Type": "application/pdf" });
  return new Response(new Uint8Array(body), { status: 200, headers });
}
